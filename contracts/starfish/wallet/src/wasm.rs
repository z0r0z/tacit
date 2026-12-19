//! Browser bindings (feature `wasm`, which proves with the operating system's randomness through `crypto.getRandomValues`): a
//! wallet from its seed, its address, scanning blocks as the landing contract's calldata carries their lists, building and proving
//! its spends, and its deposit boxes. Values cross as u64 (BigInt); a spend comes back as the bytes a leader or the landing contract's
//! queue takes.

use tacit_block_v2::{Pool, MEMO_LEN};
use wasm_bindgen::prelude::*;

use crate::exodus::{CommitRead, Elsewhere};
use crate::{hex, Address, Built, Lander, Published, Terms, Wallet};

/// An asset's terms: `new AssetTerms(asset, pool, shares)`, the asset's number (1 to 4) and its pool and shares as the last block left
/// them (its public words 13 and 14).
#[wasm_bindgen]
pub struct AssetTerms(Terms);

#[wasm_bindgen]
impl AssetTerms {
    #[wasm_bindgen(constructor)]
    pub fn new(asset: u32, pool: u64, shares: u64) -> Result<AssetTerms, JsError> {
        Ok(AssetTerms(Terms::new(asset, Pool { pool, shares }).ok_or_else(|| err("an asset the chain does not hold"))?))
    }

    /// The most shares `paid` units buy, less `slack_bps` of them.
    pub fn bought(&self, paid: u64, slack_bps: u64) -> u64 {
        self.0.bought(paid, slack_bps)
    }

    /// The most units an exit of `shares` pays out.
    #[wasm_bindgen(js_name = paidOut)]
    pub fn paid_out(&self, shares: u64) -> u64 {
        self.0.paid_out(shares)
    }

    /// The least fee a spend of the asset's notes pays, in shares.
    #[wasm_bindgen(js_name = leastFee)]
    pub fn least_fee(&self) -> u64 {
        self.0.least_fee()
    }

    /// The fewest shares a fee must be to tip `tip` units, for a spend of notes or a deposit alone.
    #[wasm_bindgen(js_name = feeForTip)]
    pub fn fee_for_tip(&self, tip: u64, of_notes: bool) -> Option<u64> {
        self.0.fee_for_tip(tip, of_notes)
    }
}

/// A proven spend: `payload` is everything a leader or the queue takes; a deposit's call arguments ride beside it.
#[wasm_bindgen]
pub struct Spent(Built);

#[wasm_bindgen]
impl Spent {
    pub fn payload(&self) -> Vec<u8> {
        self.0.payload.clone()
    }

    /// The spend's body hash, which a deposit names.
    pub fn body(&self) -> Vec<u8> {
        self.0.spend.publics[1].to_vec()
    }

    /// For a deposit, the shares and amount `deposit(asset, shares, amount, body, refund)` takes.
    #[wasm_bindgen(js_name = depositShares)]
    pub fn deposit_shares(&self) -> Option<u64> {
        self.0.deposit.map(|d| d.shares)
    }

    #[wasm_bindgen(js_name = depositAmount)]
    pub fn deposit_amount(&self) -> Option<u64> {
        self.0.deposit.map(|d| d.amount)
    }
}

/// A box's call as its owner signed it: the owner and the signature `complete` or `reclaim` takes beside the arguments the wallet
/// was given (for a completion, the refund, tip, tip address and time it is good until); a completion carries the deposit's proven
/// spend, whose body, shares and amount are the call's.
#[wasm_bindgen]
pub struct BoxCall {
    owner: [u8; 20],
    signature: [u8; 65],
    spent: Option<Built>,
}

#[wasm_bindgen]
impl BoxCall {
    pub fn owner(&self) -> Vec<u8> {
        self.owner.to_vec()
    }

    /// r ‖ s ‖ v, as `ecrecover` takes it.
    pub fn signature(&self) -> Vec<u8> {
        self.signature.to_vec()
    }

    /// A completion's deposit, proven: `payload` queues its spend, and `body`, `depositShares` and `depositAmount` are the call's.
    pub fn spent(&self) -> Option<Spent> {
        self.spent.clone().map(Spent)
    }
}

#[wasm_bindgen(js_name = Wallet)]
pub struct WalletJs(Wallet);

/// The wallet's seed from the 32-byte root of the person's sign-in (`keys::seed_from_root`): a passkey's PQ ID root, or `signatureRoot`
/// of the identity message's signature. Never the earlier Tacit key: its public key is in every tacit1 address.
#[wasm_bindgen(js_name = seedFromRoot)]
pub fn seed_from_root(root: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(crate::keys::seed_from_root(&word(root, "a root")?).to_vec())
}

/// The root of a sign-in made with a wallet's signature of the Tacit identity message, its 65 bytes with v 27 or 28
/// (`keys::signature_root`). Take it before the signature's bytes are cleared.
#[wasm_bindgen(js_name = signatureRoot)]
pub fn signature_root(signature: &[u8]) -> Result<Vec<u8>, JsError> {
    let sig: [u8; 65] = signature.try_into().map_err(|_| err("a signature of 65 bytes"))?;
    if sig[64] != 27 && sig[64] != 28 {
        return Err(err("a signature whose v is 27 or 28"));
    }
    Ok(crate::keys::signature_root(&sig).to_vec())
}

/// The short form of a whole address (`Address::encode_short`).
#[wasm_bindgen(js_name = shortAddressOf)]
pub fn short_address_of(address: &str) -> Result<String, JsError> {
    Ok(format!("{}{}", crate::keys::ADDRESS_PREFIX, hex(&Address::fingerprint_of_text(address).map_err(err)?)))
}

/// Whether the whole address `address` is the one the short form `short` names: a sender takes a fetched address only when this holds.
#[wasm_bindgen(js_name = shortAddressMatches)]
pub fn short_address_matches(short: &str, address: &str) -> Result<bool, JsError> {
    let fp = Address::decode_short(short).map_err(err)?;
    Ok(Address::fingerprint_of_text(address).map_err(err)? == fp)
}

fn err(e: impl ToString) -> JsError {
    JsError::new(&e.to_string())
}

fn word(b: &[u8], what: &str) -> Result<[u8; 32], JsError> {
    b.try_into().map_err(|_| err(format!("{what} is 32 bytes")))
}

fn eth_address(b: &[u8]) -> Result<[u8; 20], JsError> {
    b.try_into().map_err(|_| err("an Ethereum address is 20 bytes"))
}

/// `exodusBindCall`'s reading of one deployment: chain id ‖ landing contract ‖ `commits(c)` ‖ block time ‖ `frozen()`.
const READ_LEN: usize = 8 + 20 + 8 + 8 + 1;

/// Deployments as `exodusCommitCalls` takes them, 108 bytes each: chain id (u64 BE) ‖ landing contract ‖ the tokens it refuses a
/// payout to: TAC ‖ switched TAC ‖ DAI ‖ wstETH (20 bytes each).
const ELSEWHERE_LEN: usize = 8 + 20 * 5;
fn deployments(b: &[u8]) -> Result<Vec<Elsewhere>, JsError> {
    if !b.len().is_multiple_of(ELSEWHERE_LEN) {
        return Err(err("deployments of 108 bytes each (chain id, landing contract, TAC, switched TAC, DAI, wstETH)"));
    }
    Ok(b
        .chunks(ELSEWHERE_LEN)
        .map(|c| Elsewhere {
            chain_id: u64::from_be_bytes(c[..8].try_into().unwrap()),
            lander: c[8..28].try_into().unwrap(),
            tac: c[28..48].try_into().unwrap(),
            switched_tac: c[48..68].try_into().unwrap(),
            dai: c[68..88].try_into().unwrap(),
            wsteth: c[88..108].try_into().unwrap(),
        })
        .collect())
}

#[wasm_bindgen(js_class = Wallet)]
impl WalletJs {
    /// A wallet from its 32-byte seed, for the landing contract at `lander` on chain `chain_id`, the tokens it holds (TAC, the TAC
    /// it switches to, DAI, wstETH) and its boxes contract with that contract's `BOX_CODE_HASH`: none of its exits, refunds or
    /// reclaims pays any of them.
    #[wasm_bindgen(constructor)]
    #[allow(clippy::too_many_arguments)]
    pub fn new(seed: &[u8], chain_id: u64, lander: &[u8], tac: &[u8], switched_tac: &[u8], dai: &[u8], wsteth: &[u8], boxes: &[u8], box_code_hash: &[u8]) -> Result<WalletJs, JsError> {
        let l = Lander {
            chain_id,
            lander: eth_address(lander)?,
            tac: eth_address(tac)?,
            switched_tac: eth_address(switched_tac)?,
            dai: eth_address(dai)?,
            wsteth: eth_address(wsteth)?,
            boxes: eth_address(boxes)?,
            box_code_hash: word(box_code_hash, "a code hash")?,
        };
        Ok(WalletJs(Wallet::at(&word(seed, "a seed")?, &l)))
    }

    /// The counters to keep between sessions, `[next deposit nonce, next box index]`; `restoreCounters` takes them back.
    pub fn counters(&self) -> Vec<u64> {
        let (n, b) = self.0.counters();
        vec![n, b as u64]
    }

    #[wasm_bindgen(js_name = restoreCounters)]
    pub fn restore_counters(&mut self, nonce: u64, next_box: u32) {
        self.0.restore_counters(nonce, next_box);
    }

    /// Search the 128-byte record (asset, shares, body, amount) without proving or changing counters.
    /// Returns [fee in shares, nonce] or undefined within this window. Try at most 64 combinations.
    /// The body does not authenticate a refund address or establish that a deposit is pending.
    #[wasm_bindgen(js_name = findDeposit)]
    pub fn find_deposit(&self, record: &[u8], fees: &[u64], start: u64, count: u32) -> Result<Option<Vec<u64>>, JsError> {
        let record = record.try_into().map_err(|_| err("a deposit record is 128 bytes"))?;
        Ok(self.0.lookup_deposit(record, fees, start, count).map_err(err)?.map(|(fee, nonce)| vec![fee, nonce]))
    }

    /// A deposit the landing contract holds pending, its 128-byte record: no deposit this wallet hands out names its body.
    pub fn pending(&mut self, record: &[u8]) -> Result<(), JsError> {
        self.0.pending(record.try_into().map_err(|_| err("a deposit record is 128 bytes"))?);
        Ok(())
    }

    /// A new box of `asset` at the next index: its address, which anything may pay.
    #[wasm_bindgen(js_name = newBox)]
    pub fn new_box(&mut self, asset: u32) -> Result<Vec<u8>, JsError> {
        Ok(self.0.new_box(asset).map_err(err)?.address.to_vec())
    }

    /// The address of box `index` of `asset`: a wallet restored from its seed reads their balances (and code, which a used box has)
    /// index by index to find its boxes, then `restoreCounters` past the last one found.
    #[wasm_bindgen(js_name = boxAt)]
    pub fn box_at(&self, index: u32, asset: u32) -> Result<Vec<u8>, JsError> {
        Ok(self.0.box_at(index, asset).map_err(err)?.address.to_vec())
    }

    /// The owner of box `index` of `asset`: what the boxes contract's `epoch(owner, asset)` is read for.
    #[wasm_bindgen(js_name = boxOwner)]
    pub fn box_owner(&self, index: u32, asset: u32) -> Result<Vec<u8>, JsError> {
        Ok(self.0.box_at(index, asset).map_err(err)?.owner.to_vec())
    }

    /// Completes box `index` of the terms' asset into a deposit of `amount` units for `shares`, less `fee` shares: the deposit,
    /// proven, and the `complete` call its owner signed, good until `valid_until` (unix seconds). `refund` gets the deposit back if no
    /// block takes it in. The box pays `tip` base units of the asset's token (1e-18 of a token) to `tip_to`, or to whoever sends the
    /// call when `tip_to` is the zero address, so it must hold `amount` × 1e10 + `tip`. `epoch` is the boxes contract's
    /// `epoch(owner, asset)` now.
    #[wasm_bindgen(js_name = completeBox)]
    #[allow(clippy::too_many_arguments)]
    pub fn complete_box(&mut self, index: u32, terms: &AssetTerms, shares: u64, amount: u64, fee: u64, refund: &[u8], tip: u128, tip_to: &[u8], valid_until: u64, epoch: u64) -> Result<BoxCall, JsError> {
        let b = self.0.box_at(index, terms.0.asset).map_err(err)?;
        let (d, call) = self.0.complete_box(&b, &terms.0, shares, amount, fee, eth_address(refund)?, tip, eth_address(tip_to)?, valid_until, epoch).map_err(err)?;
        Ok(BoxCall { owner: call.owner, signature: call.signature, spent: Some(d.prove().map_err(err)?) })
    }

    /// The `reclaim` call of box `index` of `asset` its owner signed: the box's whole balance of `token` (zero: ETH) to `to`, good
    /// until `valid_until`.
    #[wasm_bindgen(js_name = reclaimBox)]
    pub fn reclaim_box(&self, index: u32, asset: u32, token: &[u8], to: &[u8], valid_until: u64, epoch: u64) -> Result<BoxCall, JsError> {
        let b = self.0.box_at(index, asset).map_err(err)?;
        let call = self.0.reclaim_box(&b, eth_address(token)?, eth_address(to)?, valid_until, epoch).map_err(err)?;
        Ok(BoxCall { owner: call.owner, signature: call.signature, spent: None })
    }

    pub fn address(&self) -> String {
        self.0.address().encode()
    }

    /// The address's short form, to read out or type: a sender fetches the whole address and checks it (`shortAddressMatches`).
    #[wasm_bindgen(js_name = shortAddress)]
    pub fn short_address(&self) -> String {
        self.0.address().encode_short()
    }

    pub fn height(&self) -> u64 {
        self.0.height()
    }

    /// Takes the next landed block: its leaves, memos, nullifiers and deposits as the landing contract's calldata carries them, and the
    /// note root its `Landed` event names. Returns how many notes it found for the wallet.
    pub fn scan(&mut self, leaves: &[u8], memos: &[u8], nullifiers: &[u8], deposits: &[u8], root: &[u8]) -> Result<u32, JsError> {
        if !nullifiers.len().is_multiple_of(32) {
            return Err(err("nullifiers are 32 bytes each"));
        }
        let nfs: Vec<[u8; 32]> = nullifiers.chunks(32).map(|c| c.try_into().unwrap()).collect();
        let b = Published::from_lists(leaves, memos, &nfs, deposits, Some(word(root, "a note root")?)).map_err(err)?;
        Ok(self.0.scan(&b).map_err(err)?.len() as u32)
    }

    /// Opens the notes the node is holding for this wallet before they land, without adding them to the wallet. The result is JSON so the
    /// page can say that an incoming payment is on its way while preserving the ordinary scan as the source of spendable balance.
    #[wasm_bindgen(js_name = pendingNotes)]
    pub fn pending_notes(&self, leaves: &[u8], memos: &[u8]) -> Result<String, JsError> {
        if !leaves.len().is_multiple_of(32) || memos.len() != leaves.len() / 32 * MEMO_LEN {
            return Err(err("pending notes have one 32-byte leaf and one memo per output"));
        }
        let ls: Vec<[u8; 32]> = leaves.chunks(32).map(|c| c.try_into().unwrap()).collect();
        let ms: Vec<Vec<u8>> = memos.chunks(MEMO_LEN).map(<[u8]>::to_vec).collect();
        let found = self.0.pending_notes(&ls, &ms).map_err(err)?;
        Ok(format!("[{}]", found.iter().map(|(asset, value)| format!(r#"{{"asset":{},"value":"{}"}}"#, asset, value)).collect::<Vec<_>>().join(",")))
    }

    /// The asset's unspent shares, as a decimal string.
    pub fn balance(&self, asset: u32) -> String {
        self.0.balance(asset).to_string()
    }

    /// The wallet's notes as JSON: asset, value (a decimal string), position, leaf, the heights that made and spent it.
    pub fn notes(&self) -> String {
        let items: Vec<String> = self
            .0
            .notes()
            .iter()
            .map(|n| {
                let spent = n.spent.map_or("null".to_string(), |h| h.to_string());
                format!(r#"{{"asset":{},"value":"{}","position":{},"leaf":"0x{}","made":{},"spent":{}}}"#, n.asset, n.value, n.position, hex(&n.leaf), n.made, spent)
            })
            .collect();
        format!("[{}]", items.join(","))
    }

    /// Sends `value` shares of the terms' asset to the address `to` (its text), paying `fee` shares, proven.
    pub fn send(&self, terms: &AssetTerms, to: &str, value: u64, fee: u64) -> Result<Spent, JsError> {
        let to = Address::decode_for(to, &self.0.chain).map_err(err)?;
        Ok(Spent(self.0.send(&terms.0, &to, value, fee).map_err(err)?.prove().map_err(err)?))
    }

    /// Exits `shares` of the terms' asset to the Ethereum address `to`, paying `fee` shares, proven.
    pub fn exit(&self, terms: &AssetTerms, to: &[u8], shares: u64, fee: u64) -> Result<Spent, JsError> {
        Ok(Spent(self.0.exit(&terms.0, eth_address(to)?, shares, fee).map_err(err)?.prove().map_err(err)?))
    }

    /// Moves `shares` of the terms' asset to the successor chain at `to` as `note` there (32 bytes in the successor's format), paying
    /// `fee` shares, proven.
    pub fn migrate(&self, terms: &AssetTerms, to: &[u8], note: &[u8], shares: u64, fee: u64) -> Result<Spent, JsError> {
        let note: [u8; 32] = note.try_into().map_err(|_| JsError::new("a note of 32 bytes"))?;
        Ok(Spent(self.0.migrate(&terms.0, eth_address(to)?, note, shares, fee).map_err(err)?.prove().map_err(err)?))
    }

    /// Deposits `amount` units of the terms' asset for `shares`, less `fee` shares, at the nonce the wallet's counter hands out,
    /// proven; `refund` gets it back if no block takes it in.
    pub fn deposit(&mut self, terms: &AssetTerms, shares: u64, amount: u64, fee: u64, refund: &[u8]) -> Result<Spent, JsError> {
        let refund = eth_address(refund)?;
        let nonce = self.0.take_nonce(terms.0.asset, shares, amount, fee).map_err(err)?;
        Ok(Spent(self.0.deposit(&terms.0, shares, amount, fee, nonce, refund).map_err(err)?.prove().map_err(err)?))
    }

    /// Exodus (`TacitBlocksV2.freeze`): the `commit` call that commits to bind the wallet's notes to `to`. Binding reveals this
    /// deployment's bind key and nullifier key, which spend nothing and are no other deployment's.
    #[wasm_bindgen(js_name = exodusCommitCall)]
    pub fn exodus_commit_call(&self, to: &[u8]) -> Result<Vec<u8>, JsError> {
        self.0.exodus_commit_call(eth_address(to)?).map_err(err)
    }

    /// The `commit` call for every deployment the seed's notes are on, as a JSON array of { chainId, to, data }: send each on chain
    /// `chainId` to the landing contract `to` (this wallet's first). `elsewhere` is the other deployments, 108 bytes each: the chain
    /// id (u64, big-endian), the landing contract and the tokens its `bind` refuses a payout to. Every one must be mined before binding on any (`exodusBindCall` checks).
    #[wasm_bindgen(js_name = exodusCommitCalls)]
    pub fn exodus_commit_calls(&self, to: &[u8], elsewhere: &[u8]) -> Result<String, JsError> {
        let calls = self.0.exodus_commit_calls(eth_address(to)?, &deployments(elsewhere)?).map_err(err)?;
        let items: Vec<String> =
            calls.iter().map(|((chain, l), c)| format!(r#"{{"chainId":{chain},"to":"0x{}","data":"0x{}"}}"#, hex(l), hex(c))).collect();
        Ok(format!("[{}]", items.join(",")))
    }

    /// The `bind` call, which reveals the bind key and the nullifier key (never the spend secret). `elsewhere` is as `exodusCommitCalls` took it, and `reads` what each of those
    /// deployments (this one too) says at one block its chain has settled, 45 bytes each: the chain id (u64 BE), the landing contract,
    /// `commits(c)` for the commitment `exodusCommitCalls` sent there (u64 BE), the block's time (u64 BE) and `frozen()` (one byte, 0
    /// or 1). It refuses until every commitment is mined in a block before the one read, this chain is frozen and its commitment is an
    /// hour old.
    #[wasm_bindgen(js_name = exodusBindCall)]
    pub fn exodus_bind_call(&self, to: &[u8], elsewhere: &[u8], reads: &[u8]) -> Result<Vec<u8>, JsError> {
        if !reads.len().is_multiple_of(READ_LEN) {
            return Err(err("readings of 45 bytes each"));
        }
        let u64_at = |b: &[u8], at: usize| u64::from_be_bytes(b[at..at + 8].try_into().unwrap());
        let reads: Vec<CommitRead> = reads
            .chunks(READ_LEN)
            .map(|b| CommitRead {
                chain_id: u64_at(b, 0),
                lander: b[8..28].try_into().unwrap(),
                committed: u64_at(b, 28),
                now: u64_at(b, 36),
                frozen: b[44] != 0,
            })
            .collect();
        self.0.exodus_bind_call(eth_address(to)?, &deployments(elsewhere)?, &reads).map_err(err)
    }

    /// The nullifiers of the notes an exodus pays (every one worth something, spent or not by any node's say), 32 bytes each: the node's `GET /exodus?nullifier=`
    /// gives each one's witness.
    #[wasm_bindgen(js_name = exodusNullifiers)]
    pub fn exodus_nullifiers(&self) -> Vec<u8> {
        self.0.exodus_notes().flat_map(|n| n.nullifier).collect()
    }

    /// The `exit` calls that pay out every unspent note, as a JSON array of hex calldata (each one at most five notes), from the
    /// frozen state's bytes (the node's `GET /exodus`) and a witness for each nullifier (`exodus::WITNESS_LEN` bytes each, as the
    /// node's `GET /exodus?nullifier=` gives it, in any order). The wallet must have scanned every block up to the frozen state.
    /// `bound` is `bindings(owner).to` as read from the chain, and `to` the wallet's own address: with any other bound, it refuses.
    #[wasm_bindgen(js_name = exodusExitCalls)]
    pub fn exodus_exit_calls(&self, state: &[u8], witnesses: &[u8], bound: &[u8], to: &[u8]) -> Result<String, JsError> {
        let frozen = crate::exodus::Frozen::from_state(state).ok_or_else(|| err("the frozen state's bytes"))?;
        if !witnesses.len().is_multiple_of(crate::exodus::WITNESS_LEN) {
            return Err(err(format!("witnesses are {} bytes each", crate::exodus::WITNESS_LEN)));
        }
        let by_nf: std::collections::HashMap<[u8; 32], tacit_block_v2::nf_tree::NfLow> =
            witnesses.chunks(crate::exodus::WITNESS_LEN).filter_map(crate::exodus::witness_from_bytes).collect();
        let exits = self.0.exodus_exits(&frozen, |nf| by_nf.get(nf).cloned()).map_err(err)?;
        let calls: Vec<String> =
            self.0.exodus_exit_calls(&exits, eth_address(bound)?, eth_address(to)?).map_err(err)?.iter().map(|c| format!(r#""0x{}""#, hex(c))).collect();
        Ok(format!("[{}]", calls.join(",")))
    }
}
