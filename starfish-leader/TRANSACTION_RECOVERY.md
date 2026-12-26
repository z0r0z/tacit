# Settlement and landing transaction recovery

The builtin Starfish settlement and final `land` sender save their signed transactions to `ARCHIVE_DIR/transaction.json` before broadcasting. Each fee replacement is saved before it is sent. The file is independent of `held.json`: expiry or invalidation of a held block must not erase an unresolved Ethereum transaction.

The journal binds a transaction to its chain, sender, nonce, recipient, calldata and operation identity (held height/public values and settlement call index, or final landing). It stores signed bytes and locally computed hashes, not the private key. Both the journal and the mandatory held-output checkpoint flush the temporary file before rename and flush the containing directory afterward.

At the transaction lock, recovery checks saved hashes for receipts. With no receipt and no consumed nonce, it can rebroadcast only the last saved signed bytes. It does not sign at another nonce or add a new fee replacement during recovery. The next lock attempt checks again. Other paths using the same leader transaction lock wait until this record resolves; a separate registrar key is unaffected. Gas refill approvals and swaps, payouts, announcements, seeds and registrations are not themselves made crash-durable by this change.

A successful receipt is returned to the same operation without another send. A confirmed reverted receipt permits retry. A saved receipt is checked again rather than treated as permanently canonical; if it disappears, the record becomes unresolved again. This is receipt-based recovery, not finalized-chain accounting.

Journal corruption, wrong chain/sender, save failure, unreadable receipts, or a consumed nonce with no known receipt stop new submissions through the lock. The exit ledger can retry a payout after `nonceTaken` by checking what is still owed. For a journaled settlement or landing, the chain count can advance before the RPC serves our own receipt. Recovery checks again on the next lock attempt and resumes automatically if a saved hash resolves. If another process such as the V1 leader consumed the nonce and no saved hash resolves, all new sends through that lock stay blocked until the operator reconciles the journal against chain history. Do not delete an unresolved journal merely to unblock the leader. Beta propagates an initial underpriced rejection to the caller. A journaled call treats that outcome as uncertain. Recovery checks the saved hashes and may resend only identical bytes at the original nonce. Repeated RPC rejection, a dropped transaction whose saved fees are now too low, or a stale held proof may require operator intervention. Automatic cancellation and recovery fee bumps are outside this patch.

The journal assumes one Starfish leader process owns the archive. It is not a cross-process nonce allocator. The optional `beforeBroadcast` hook in the shared RPC sender does not change callers that do not supply it. Existing transactions broadcast before this feature was installed cannot be retroactively recovered from an absent journal.

## Reconciling a blocked key

Payouts blocked by the journal stay queued and become eligible again after 30 seconds without consuming a payout retry. Even completed receipts are rechecked for reorgs. A temporary RPC outage can therefore pause the key. Restore RPC access and allow the next lock attempt to recheck before intervening.

1. For a persistent mismatch, pause all processes using the sender. Preserve private copies of the journal, held state and logs. Never publish signed bytes.
2. Verify chain ID, sender, nonce and every saved hash against independent synchronized nodes. Check the canonical transaction at that sender and nonce, its receipt, and the settlement or landing state for the recorded height and call.
3. If a saved hash mined, restore access to an endpoint serving its receipt and let recovery process it. If the nonce remains free, leave the journal intact. Check for the two stalls below before attributing the delay to fees. Recovery retries identical bytes only.
4. If a different transaction is finalized at that nonce, verify its effects and reconcile held progress with canonical contract state before retiring the stale journal under operator supervision. Keep the archived copy. If the evidence is incomplete or storage is damaged, keep the sender paused and seek operator review.
5. Resume one leader, check the next lock result, and verify queued payouts against the contract's outstanding balances.

## When gas refills cannot restore progress

An unresolved journal blocks every transaction through the same lock, including refill approval, swap and allowance cleanup. A fee update or a log saying the transaction was rebroadcast does not prove the RPC accepted it. Recovery can report a rebroadcast even when the RPC rejected the bytes. Keep the sender paused during manual reconciliation. Never bypass the lock or move the saved call to another nonce.

### The confirmed transaction count is below the saved nonce

For example, a refill approval at nonce 7 can still be pending when a restarted leader journals settlement at nonce 8. If the approval drops, replaying 8 cannot advance the confirmed count past 7. An earlier payout can leave the same gap.

Compare the sender's latest and pending counts across independent nodes. A pending count alone cannot establish that the earlier transaction mined or disappeared. Identify each missing predecessor from the sender's other processes, private logs and chain history. Check whether a refill approval or swap already took effect. If the predecessor is still pending, monitor its receipt. If its fate is unclear, escalate to the operator. Resolving a missing lower nonce requires separate operator reconciliation. The journal cannot reconstruct that transaction. Verify canonical progress through the lower nonces before resuming the saved call.

### The saved transaction exceeds the available ETH

The leader checks landing coverage before sending, but balances and fee estimates can change. A settlement rejected for insufficient funds can already be journaled. The automatic refill then needs the very lock that recovery is blocking.

Compare the sender's balance with the saved transaction's maximum upfront cost (gas limit times max fee per gas, plus value). Lower base fees do not change the signed cap. If the balance is insufficient, arrange an independently authorised ETH top-up from outside the blocked sender. Verify the balance on the correct chain. Do not rely on the next refill interval.

After either condition clears, follow the resume step above. Verify a saved hash has a canonical receipt and check its status and held progress. If a refill approval mined before a blocked swap, inspect the token allowance for zRouter. Cleanup may have been blocked silently and is not automatically retried.

## Validation

Run from the repository root:

```sh
node --require ./tools/noweb.cjs --test tests/starfish-refill-recovery.test.mjs tests/starfish-durable-send.test.mjs tests/starfish-settlement-*.test.mjs tests/starfish-leader-*.test.mjs tests/tacit-leader-rpc.test.mjs
```

The refill suite runs manually with simulated RPC and a fresh leader context over the same disk journal. Its two stall cases sign synthetic transactions locally, simulate a dropped predecessor or insufficient funds, then restore the missing condition and verify recovery of the original hash. They stub subsequent refill sends and do not exercise the full landing preflight.

The durable-send tests terminate and restart child processes with real disk state, real settlement and signing modules, and synthetic RPC responses. Cases include termination before broadcast, after acceptance, after a replacement, and after an accepted-but-disconnected submission. Only nonce zero is signed in these restart cases; recovery uses identical saved bytes and consumes a later receipt. Further checks cover persistence failures, reverts, receipt disappearance, malformed journals, operation identity, and the leader's transaction lock.

These tests do not run the full leader service, real Ethereum execution, funded transactions, or a physical power-loss experiment. The unit suite reports unavailable ABI-artifact comparison and zk-fixture checks separately when their build artifacts are absent.

A regression test recovers a pending receipt while the RPC node is behind. The leader records the mined step, waits for the node to reach the receipt block, then stops before the next payment when the chain check reports a competing landing.
