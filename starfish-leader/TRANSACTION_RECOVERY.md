# Settlement and landing transaction recovery

The builtin Starfish settlement and final `land` sender save their signed transactions to `ARCHIVE_DIR/transaction.json` before broadcasting. Each fee replacement is saved before it is sent. The file is independent of `held.json`: expiry or invalidation of a held block must not erase an unresolved Ethereum transaction.

The journal binds a transaction to its chain, sender, nonce, recipient, calldata and operation identity (held height/public values and settlement call index, or final landing). It stores signed bytes and locally computed hashes, not the private key. Both the journal and the mandatory held-output checkpoint flush the temporary file before rename and flush the containing directory afterward.

At the transaction lock, recovery checks saved hashes for receipts. With no receipt and no consumed nonce, it can rebroadcast only the last saved signed bytes. It does not sign at another nonce or add a new fee replacement during recovery. The next lock attempt checks again. Other paths using the same leader transaction lock wait until this record resolves; a separate registrar key is unaffected. Payouts, announcements, seeds and registrations are not themselves made crash-durable by this change.

A successful receipt is returned to the same operation without another send. A confirmed reverted receipt permits retry. A saved receipt is checked again rather than treated as permanently canonical; if it disappears, the record becomes unresolved again. This is receipt-based recovery, not finalized-chain accounting.

Journal corruption, wrong chain/sender, save failure, unreadable receipts, or a consumed nonce with no known receipt stop new submissions through the lock. The exit ledger can retry a payout after `nonceTaken` by checking what is still owed. For a journaled settlement or landing, the chain count can advance before the RPC serves our own receipt. Recovery checks again on the next lock attempt and resumes automatically if a saved hash resolves. If another process such as the V1 leader consumed the nonce and no saved hash resolves, all new sends through that lock stay blocked until the operator reconciles the journal against chain history. Do not delete an unresolved journal merely to unblock the leader. Beta propagates an initial underpriced rejection to the caller. A journaled call treats that outcome as uncertain. Recovery checks the saved hashes and may resend only identical bytes at the original nonce. Repeated RPC rejection, a dropped transaction whose saved fees are now too low, or a stale held proof may require operator intervention. Automatic cancellation and recovery fee bumps are outside this patch.

The journal assumes one Starfish leader process owns the archive. It is not a cross-process nonce allocator. The optional `beforeBroadcast` hook in the shared RPC sender does not change callers that do not supply it. Existing transactions broadcast before this feature was installed cannot be retroactively recovered from an absent journal.

## Reconciling a blocked key

Payouts blocked by the journal stay queued and become eligible again after 30 seconds without consuming a payout retry. Even completed receipts are rechecked for reorgs. A temporary RPC outage can therefore pause the key. Restore RPC access and allow the next lock attempt to recheck before intervening.

1. For a persistent mismatch, pause all processes using the sender. Preserve private copies of the journal, held state and logs. Never publish signed bytes.
2. Verify chain ID, sender, nonce and every saved hash against independent synchronized nodes. Check the canonical transaction at that sender and nonce, its receipt, and the settlement or landing state for the recorded height and call.
3. If a saved hash mined, restore access to an endpoint serving its receipt and let recovery process it. If the nonce remains free, leave the journal intact. Recovery retries identical bytes only. Wait for fees to fall if necessary.
4. If a different transaction is finalized at that nonce, verify its effects and reconcile held progress with canonical contract state before retiring the stale journal under operator supervision. Keep the archived copy. If the evidence is incomplete or storage is damaged, keep the sender paused and seek operator review.
5. Resume one leader, check the next lock result, and verify queued payouts against the contract's outstanding balances.

## Validation

Run from the repository root:

```sh
node --require ./tools/noweb.cjs --test tests/starfish-durable-send.test.mjs tests/starfish-settlement-*.test.mjs tests/starfish-leader-*.test.mjs tests/tacit-leader-rpc.test.mjs
```

The new tests terminate and restart child processes with real disk state, real settlement and signing modules, and synthetic RPC responses. Cases include termination before broadcast, after acceptance, after a replacement, and after an accepted-but-disconnected submission. Only nonce zero is signed in these restart cases; recovery uses identical saved bytes and consumes a later receipt. Further checks cover persistence failures, reverts, receipt disappearance, malformed journals, operation identity, and the leader's transaction lock.

These tests do not run the full leader service, real Ethereum execution, funded transactions, or a physical power-loss experiment. The unit suite reports unavailable ABI-artifact comparison and zk-fixture checks separately when their build artifacts are absent.

A regression test recovers a pending receipt while the RPC node is behind. The leader records the mined step, waits for the node to reach the receipt block, then stops before the next payment when the chain check reports a competing landing.
