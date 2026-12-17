/* @ts-self-types="./tacit_wallet_v2.d.ts" */

/**
 * An asset's terms: `new AssetTerms(asset, pool, shares)`, the asset's number (1 to 4) and its pool and shares as the last block left
 * them (its public words 13 and 14).
 */
export class AssetTerms {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        AssetTermsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_assetterms_free(ptr, 0);
    }
    /**
     * The most shares `paid` units buy, less `slack_bps` of them.
     * @param {bigint} paid
     * @param {bigint} slack_bps
     * @returns {bigint}
     */
    bought(paid, slack_bps) {
        const ret = wasm.assetterms_bought(this.__wbg_ptr, paid, slack_bps);
        return BigInt.asUintN(64, ret);
    }
    /**
     * The fewest shares a fee must be to tip `tip` units, for a spend of notes or a deposit alone.
     * @param {bigint} tip
     * @param {boolean} of_notes
     * @returns {bigint | undefined}
     */
    feeForTip(tip, of_notes) {
        const ret = wasm.assetterms_feeForTip(this.__wbg_ptr, tip, of_notes);
        return ret[0] === 0 ? undefined : BigInt.asUintN(64, ret[1]);
    }
    /**
     * The least fee a spend of the asset's notes pays, in shares.
     * @returns {bigint}
     */
    leastFee() {
        const ret = wasm.assetterms_leastFee(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
    /**
     * @param {number} asset
     * @param {bigint} pool
     * @param {bigint} shares
     */
    constructor(asset, pool, shares) {
        const ret = wasm.assetterms_new(asset, pool, shares);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        AssetTermsFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * The most units an exit of `shares` pays out.
     * @param {bigint} shares
     * @returns {bigint}
     */
    paidOut(shares) {
        const ret = wasm.assetterms_paidOut(this.__wbg_ptr, shares);
        return BigInt.asUintN(64, ret);
    }
}
if (Symbol.dispose) AssetTerms.prototype[Symbol.dispose] = AssetTerms.prototype.free;

/**
 * A box's call as its owner signed it: the owner and the signature `complete` or `reclaim` takes beside the arguments the wallet
 * was given (for a completion, the refund, tip, tip address and time it is good until); a completion carries the deposit's proven
 * spend, whose body, shares and amount are the call's.
 */
export class BoxCall {
    static __wrap(ptr) {
        const obj = Object.create(BoxCall.prototype);
        obj.__wbg_ptr = ptr;
        BoxCallFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        BoxCallFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_boxcall_free(ptr, 0);
    }
    /**
     * @returns {Uint8Array}
     */
    owner() {
        const ret = wasm.boxcall_owner(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * r ‖ s ‖ v, as `ecrecover` takes it.
     * @returns {Uint8Array}
     */
    signature() {
        const ret = wasm.boxcall_signature(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * A completion's deposit, proven: `payload` queues its spend, and `body`, `depositShares` and `depositAmount` are the call's.
     * @returns {Spent | undefined}
     */
    spent() {
        const ret = wasm.boxcall_spent(this.__wbg_ptr);
        return ret === 0 ? undefined : Spent.__wrap(ret);
    }
}
if (Symbol.dispose) BoxCall.prototype[Symbol.dispose] = BoxCall.prototype.free;

/**
 * A proven spend: `payload` is everything a leader or the queue takes; a deposit's call arguments ride beside it.
 */
export class Spent {
    static __wrap(ptr) {
        const obj = Object.create(Spent.prototype);
        obj.__wbg_ptr = ptr;
        SpentFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SpentFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_spent_free(ptr, 0);
    }
    /**
     * The spend's body hash, which a deposit names.
     * @returns {Uint8Array}
     */
    body() {
        const ret = wasm.spent_body(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {bigint | undefined}
     */
    depositAmount() {
        const ret = wasm.spent_depositAmount(this.__wbg_ptr);
        return ret[0] === 0 ? undefined : BigInt.asUintN(64, ret[1]);
    }
    /**
     * For a deposit, the shares and amount `deposit(asset, shares, amount, body, refund)` takes.
     * @returns {bigint | undefined}
     */
    depositShares() {
        const ret = wasm.spent_depositShares(this.__wbg_ptr);
        return ret[0] === 0 ? undefined : BigInt.asUintN(64, ret[1]);
    }
    /**
     * @returns {Uint8Array}
     */
    payload() {
        const ret = wasm.spent_payload(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}
if (Symbol.dispose) Spent.prototype[Symbol.dispose] = Spent.prototype.free;

export class Wallet {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WalletFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wallet_free(ptr, 0);
    }
    /**
     * @returns {string}
     */
    address() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wallet_address(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The asset's unspent shares, as a decimal string.
     * @param {number} asset
     * @returns {string}
     */
    balance(asset) {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wallet_balance(this.__wbg_ptr, asset);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The address of box `index` of `asset`: a wallet restored from its seed reads their balances (and code, which a used box has)
     * index by index to find its boxes, then `restoreCounters` past the last one found.
     * @param {number} index
     * @param {number} asset
     * @returns {Uint8Array}
     */
    boxAt(index, asset) {
        const ret = wasm.wallet_boxAt(this.__wbg_ptr, index, asset);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * The owner of box `index` of `asset`: what the boxes contract's `epoch(owner, asset)` is read for.
     * @param {number} index
     * @param {number} asset
     * @returns {Uint8Array}
     */
    boxOwner(index, asset) {
        const ret = wasm.wallet_boxOwner(this.__wbg_ptr, index, asset);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Completes box `index` of the terms' asset into a deposit of `amount` units for `shares`, less `fee` shares: the deposit,
     * proven, and the `complete` call its owner signed, good until `valid_until` (unix seconds). `refund` gets the deposit back if no
     * block takes it in. The box pays `tip` base units of the asset's token (1e-18 of a token) to `tip_to`, or to whoever sends the
     * call when `tip_to` is the zero address, so it must hold `amount` × 1e10 + `tip`. `epoch` is the boxes contract's
     * `epoch(owner, asset)` now.
     * @param {number} index
     * @param {AssetTerms} terms
     * @param {bigint} shares
     * @param {bigint} amount
     * @param {bigint} fee
     * @param {Uint8Array | number[]} refund
     * @param {bigint} tip
     * @param {Uint8Array | number[]} tip_to
     * @param {bigint} valid_until
     * @param {bigint} epoch
     * @returns {BoxCall}
     */
    completeBox(index, terms, shares, amount, fee, refund, tip, tip_to, valid_until, epoch) {
        _assertClass(terms, AssetTerms);
        const val3 = +index;
        const val4 = BigInt.asIntN(64, shares);
        const val5 = BigInt.asIntN(64, amount);
        const val6 = BigInt.asIntN(64, fee);
        const val7 = BigInt.asIntN(64, tip);
        const val8 = BigInt.asIntN(64, (tip >> BigInt(64)));
        const val9 = BigInt.asIntN(64, valid_until);
        const val10 = BigInt.asIntN(64, epoch);
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(refund, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(tip_to, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.wallet_completeBox(this.__wbg_ptr, val3, terms.__wbg_ptr, val4, val5, val6, ptr0, len0, val7, val8, ptr1, len1, val9, val10);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return BoxCall.__wrap(ret[0]);
    }
    /**
     * The counters to keep between sessions, `[next deposit nonce, next box index]`; `restoreCounters` takes them back.
     * @returns {BigUint64Array}
     */
    counters() {
        const ret = wasm.wallet_counters(this.__wbg_ptr);
        var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * Deposits `amount` units of the terms' asset for `shares`, less `fee` shares, at the nonce the wallet's counter hands out,
     * proven; `refund` gets it back if no block takes it in.
     * @param {AssetTerms} terms
     * @param {bigint} shares
     * @param {bigint} amount
     * @param {bigint} fee
     * @param {Uint8Array | number[]} refund
     * @returns {Spent}
     */
    deposit(terms, shares, amount, fee, refund) {
        _assertClass(terms, AssetTerms);
        const val2 = BigInt.asIntN(64, shares);
        const val3 = BigInt.asIntN(64, amount);
        const val4 = BigInt.asIntN(64, fee);
        const ptr0 = passArray8ToWasm0(refund, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wallet_deposit(this.__wbg_ptr, terms.__wbg_ptr, val2, val3, val4, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Spent.__wrap(ret[0]);
    }
    /**
     * Exits `shares` of the terms' asset to the Ethereum address `to`, paying `fee` shares, proven.
     * @param {AssetTerms} terms
     * @param {Uint8Array | number[]} to
     * @param {bigint} shares
     * @param {bigint} fee
     * @returns {Spent}
     */
    exit(terms, to, shares, fee) {
        _assertClass(terms, AssetTerms);
        const val2 = BigInt.asIntN(64, shares);
        const val3 = BigInt.asIntN(64, fee);
        const ptr0 = passArray8ToWasm0(to, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wallet_exit(this.__wbg_ptr, terms.__wbg_ptr, ptr0, len0, val2, val3);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Spent.__wrap(ret[0]);
    }
    /**
     * The `bind` call, which reveals the bind key and the nullifier key (never the spend secret). `elsewhere` is as `exodusCommitCalls` took it, and `reads` what each of those
     * deployments (this one too) says at one block its chain has settled, 45 bytes each: the chain id (u64 BE), the landing contract,
     * `commits(c)` for the commitment `exodusCommitCalls` sent there (u64 BE), the block's time (u64 BE) and `frozen()` (one byte, 0
     * or 1). It refuses until every commitment is mined in a block before the one read, this chain is frozen and its commitment is an
     * hour old.
     * @param {Uint8Array | number[]} to
     * @param {Uint8Array | number[]} elsewhere
     * @param {Uint8Array | number[]} reads
     * @returns {Uint8Array}
     */
    exodusBindCall(to, elsewhere, reads) {
        let ptr0, len0, ptr1, len1, ptr2, len2;
        try {
            ptr0 = passArray8ToWasm0(to, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(elsewhere, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passArray8ToWasm0(reads, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.wallet_exodusBindCall(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v4 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v4;
    }
    /**
     * Exodus (`TacitBlocksV2.freeze`): the `commit` call that commits to bind the wallet's notes to `to`. Binding reveals this
     * deployment's bind key and nullifier key, which spend nothing and are no other deployment's.
     * @param {Uint8Array | number[]} to
     * @returns {Uint8Array}
     */
    exodusCommitCall(to) {
        const ptr0 = passArray8ToWasm0(to, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wallet_exodusCommitCall(this.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * The `commit` call for every deployment the seed's notes are on, as a JSON array of { chainId, to, data }: send each on chain
     * `chainId` to the landing contract `to` (this wallet's first). `elsewhere` is the other deployments, 108 bytes each: the chain
     * id (u64, big-endian), the landing contract and the tokens its `bind` refuses a payout to. Every one must be mined before binding on any (`exodusBindCall` checks).
     * @param {Uint8Array | number[]} to
     * @param {Uint8Array | number[]} elsewhere
     * @returns {string}
     */
    exodusCommitCalls(to, elsewhere) {
        let deferred4_0;
        let deferred4_1;
        try {
            let ptr0, len0, ptr1, len1;
            try {
                ptr0 = passArray8ToWasm0(to, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray8ToWasm0(elsewhere, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
                throw e;
            }
            const ret = wasm.wallet_exodusCommitCalls(this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var ptr3 = ret[0];
            var len3 = ret[1];
            if (ret[3]) {
                ptr3 = 0; len3 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred4_0 = ptr3;
            deferred4_1 = len3;
            return getStringFromWasm0(ptr3, len3);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * The `exit` calls that pay out every unspent note, as a JSON array of hex calldata (each one at most five notes), from the
     * frozen state's bytes (the node's `GET /exodus`) and a witness for each nullifier (`exodus::WITNESS_LEN` bytes each, as the
     * node's `GET /exodus?nullifier=` gives it, in any order). The wallet must have scanned every block up to the frozen state.
     * `bound` is `bindings(owner).to` as read from the chain, and `to` the wallet's own address: with any other bound, it refuses.
     * @param {Uint8Array | number[]} state
     * @param {Uint8Array | number[]} witnesses
     * @param {Uint8Array | number[]} bound
     * @param {Uint8Array | number[]} to
     * @returns {string}
     */
    exodusExitCalls(state, witnesses, bound, to) {
        let deferred6_0;
        let deferred6_1;
        try {
            let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
            try {
                ptr0 = passArray8ToWasm0(state, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray8ToWasm0(witnesses, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
                ptr2 = passArray8ToWasm0(bound, wasm.__wbindgen_malloc);
                len2 = WASM_VECTOR_LEN;
                ptr3 = passArray8ToWasm0(to, wasm.__wbindgen_malloc);
                len3 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
                if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
                throw e;
            }
            const ret = wasm.wallet_exodusExitCalls(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
            var ptr5 = ret[0];
            var len5 = ret[1];
            if (ret[3]) {
                ptr5 = 0; len5 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred6_0 = ptr5;
            deferred6_1 = len5;
            return getStringFromWasm0(ptr5, len5);
        } finally {
            wasm.__wbindgen_free(deferred6_0, deferred6_1, 1);
        }
    }
    /**
     * The nullifiers of the notes an exodus pays (every one worth something, spent or not by any node's say), 32 bytes each: the node's `GET /exodus?nullifier=`
     * gives each one's witness.
     * @returns {Uint8Array}
     */
    exodusNullifiers() {
        const ret = wasm.wallet_exodusNullifiers(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {bigint}
     */
    height() {
        const ret = wasm.wallet_height(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
    /**
     * Moves `shares` of the terms' asset to the successor chain at `to` as `note` there (32 bytes in the successor's format), paying
     * `fee` shares, proven.
     * @param {AssetTerms} terms
     * @param {Uint8Array | number[]} to
     * @param {Uint8Array | number[]} note
     * @param {bigint} shares
     * @param {bigint} fee
     * @returns {Spent}
     */
    migrate(terms, to, note, shares, fee) {
        _assertClass(terms, AssetTerms);
        const val3 = BigInt.asIntN(64, shares);
        const val4 = BigInt.asIntN(64, fee);
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(to, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(note, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.wallet_migrate(this.__wbg_ptr, terms.__wbg_ptr, ptr0, len0, ptr1, len1, val3, val4);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Spent.__wrap(ret[0]);
    }
    /**
     * A new box of `asset` at the next index: its address, which anything may pay.
     * @param {number} asset
     * @returns {Uint8Array}
     */
    newBox(asset) {
        const ret = wasm.wallet_newBox(this.__wbg_ptr, asset);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * A wallet from its 32-byte seed, for the landing contract at `lander` on chain `chain_id`, the tokens it holds (TAC, the TAC
     * it switches to, DAI, wstETH) and its boxes contract with that contract's `BOX_CODE_HASH`: none of its exits, refunds or
     * reclaims pays any of them.
     * @param {Uint8Array | number[]} seed
     * @param {bigint} chain_id
     * @param {Uint8Array | number[]} lander
     * @param {Uint8Array | number[]} tac
     * @param {Uint8Array | number[]} switched_tac
     * @param {Uint8Array | number[]} dai
     * @param {Uint8Array | number[]} wsteth
     * @param {Uint8Array | number[]} boxes
     * @param {Uint8Array | number[]} box_code_hash
     */
    constructor(seed, chain_id, lander, tac, switched_tac, dai, wsteth, boxes, box_code_hash) {
        const val9 = BigInt.asIntN(64, chain_id);
        let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7;
        try {
            ptr0 = passArray8ToWasm0(seed, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(lander, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passArray8ToWasm0(tac, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
            ptr3 = passArray8ToWasm0(switched_tac, wasm.__wbindgen_malloc);
            len3 = WASM_VECTOR_LEN;
            ptr4 = passArray8ToWasm0(dai, wasm.__wbindgen_malloc);
            len4 = WASM_VECTOR_LEN;
            ptr5 = passArray8ToWasm0(wsteth, wasm.__wbindgen_malloc);
            len5 = WASM_VECTOR_LEN;
            ptr6 = passArray8ToWasm0(boxes, wasm.__wbindgen_malloc);
            len6 = WASM_VECTOR_LEN;
            ptr7 = passArray8ToWasm0(box_code_hash, wasm.__wbindgen_malloc);
            len7 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr7) { wasm.__wbindgen_free(ptr7, len7 * 1, 1); }
            if (ptr6) { wasm.__wbindgen_free(ptr6, len6 * 1, 1); }
            if (ptr5) { wasm.__wbindgen_free(ptr5, len5 * 1, 1); }
            if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 1, 1); }
            if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.wallet_new(ptr0, len0, val9, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        WalletFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * The wallet's notes as JSON: asset, value (a decimal string), position, leaf, the heights that made and spent it.
     * @returns {string}
     */
    notes() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wallet_notes(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Opens the notes the node is holding for this wallet before they land, without adding them to the wallet. The result is JSON so the
     * page can say that an incoming payment is on its way while preserving the ordinary scan as the source of spendable balance.
     * @param {Uint8Array | number[]} leaves
     * @param {Uint8Array | number[]} memos
     * @returns {string}
     */
    pendingNotes(leaves, memos) {
        let deferred4_0;
        let deferred4_1;
        try {
            let ptr0, len0, ptr1, len1;
            try {
                ptr0 = passArray8ToWasm0(leaves, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray8ToWasm0(memos, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
                throw e;
            }
            const ret = wasm.wallet_pendingNotes(this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var ptr3 = ret[0];
            var len3 = ret[1];
            if (ret[3]) {
                ptr3 = 0; len3 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred4_0 = ptr3;
            deferred4_1 = len3;
            return getStringFromWasm0(ptr3, len3);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * A deposit the landing contract holds pending, its 128-byte record: no deposit this wallet hands out names its body.
     * @param {Uint8Array | number[]} record
     */
    pending(record) {
        const ptr0 = passArray8ToWasm0(record, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wallet_pending(this.__wbg_ptr, ptr0, len0);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * The `reclaim` call of box `index` of `asset` its owner signed: the box's whole balance of `token` (zero: ETH) to `to`, good
     * until `valid_until`.
     * @param {number} index
     * @param {number} asset
     * @param {Uint8Array | number[]} token
     * @param {Uint8Array | number[]} to
     * @param {bigint} valid_until
     * @param {bigint} epoch
     * @returns {BoxCall}
     */
    reclaimBox(index, asset, token, to, valid_until, epoch) {
        const val3 = +index;
        const val4 = +asset;
        const val5 = BigInt.asIntN(64, valid_until);
        const val6 = BigInt.asIntN(64, epoch);
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(token, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(to, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.wallet_reclaimBox(this.__wbg_ptr, val3, val4, ptr0, len0, ptr1, len1, val5, val6);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return BoxCall.__wrap(ret[0]);
    }
    /**
     * @param {bigint} nonce
     * @param {number} next_box
     */
    restoreCounters(nonce, next_box) {
        wasm.wallet_restoreCounters(this.__wbg_ptr, nonce, next_box);
    }
    /**
     * Takes the next landed block: its leaves, memos, nullifiers and deposits as the landing contract's calldata carries them, and the
     * note root its `Landed` event names. Returns how many notes it found for the wallet.
     * @param {Uint8Array | number[]} leaves
     * @param {Uint8Array | number[]} memos
     * @param {Uint8Array | number[]} nullifiers
     * @param {Uint8Array | number[]} deposits
     * @param {Uint8Array | number[]} root
     * @returns {number}
     */
    scan(leaves, memos, nullifiers, deposits, root) {
        let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4;
        try {
            ptr0 = passArray8ToWasm0(leaves, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(memos, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passArray8ToWasm0(nullifiers, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
            ptr3 = passArray8ToWasm0(deposits, wasm.__wbindgen_malloc);
            len3 = WASM_VECTOR_LEN;
            ptr4 = passArray8ToWasm0(root, wasm.__wbindgen_malloc);
            len4 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 1, 1); }
            if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.wallet_scan(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
    }
    /**
     * Sends `value` shares of the terms' asset to the address `to` (its text), paying `fee` shares, proven.
     * @param {AssetTerms} terms
     * @param {string} to
     * @param {bigint} value
     * @param {bigint} fee
     * @returns {Spent}
     */
    send(terms, to, value, fee) {
        _assertClass(terms, AssetTerms);
        const val2 = BigInt.asIntN(64, value);
        const val3 = BigInt.asIntN(64, fee);
        const ptr0 = passStringToWasm0(to, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wallet_send(this.__wbg_ptr, terms.__wbg_ptr, ptr0, len0, val2, val3);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Spent.__wrap(ret[0]);
    }
    /**
     * The address's short form, to read out or type: a sender fetches the whole address and checks it (`shortAddressMatches`).
     * @returns {string}
     */
    shortAddress() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wallet_shortAddress(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
}
if (Symbol.dispose) Wallet.prototype[Symbol.dispose] = Wallet.prototype.free;

/**
 * The wallet's seed from the 32-byte root of the person's sign-in (`keys::seed_from_root`): a passkey's PQ ID root, or `signatureRoot`
 * of the identity message's signature. Never the earlier Tacit key: its public key is in every tacit1 address.
 * @param {Uint8Array | number[]} root
 * @returns {Uint8Array}
 */
export function seedFromRoot(root) {
    const ptr0 = passArray8ToWasm0(root, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.seedFromRoot(ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v2;
}

/**
 * Whether the whole address `address` is the one the short form `short` names: a sender takes a fetched address only when this holds.
 * @param {string} short
 * @param {string} address
 * @returns {boolean}
 */
export function shortAddressMatches(short, address) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(short, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(address, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.shortAddressMatches(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] !== 0;
}

/**
 * The short form of a whole address (`Address::encode_short`).
 * @param {string} address
 * @returns {string}
 */
export function shortAddressOf(address) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passStringToWasm0(address, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.shortAddressOf(ptr0, len0);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * The root of a sign-in made with a wallet's signature of the Tacit identity message, its 65 bytes with v 27 or 28
 * (`keys::signature_root`). Take it before the signature's bytes are cleared.
 * @param {Uint8Array | number[]} signature
 * @returns {Uint8Array}
 */
export function signatureRoot(signature) {
    const ptr0 = passArray8ToWasm0(signature, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.signatureRoot(ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v2;
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_208446807d0d1e30: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_getRandomValues_8b6f1f663e6f188d: function() { return handleError(function (arg0, arg1) {
            globalThis.crypto.getRandomValues(getArrayU8FromWasm0(arg0, arg1));
        }, arguments); },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            table.set(0, undefined);
            table.set(1024, undefined);
            table.set(1025, null);
            table.set(1026, true);
            table.set(1027, false);
        },
    };
    return {
        __proto__: null,
        "./tacit_wallet_v2_bg.js": import0,
    };
}

const AssetTermsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_assetterms_free(ptr, 1));
const BoxCallFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_boxcall_free(ptr, 1));
const SpentFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_spent_free(ptr, 1));
const WalletFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wallet_free(ptr, 1));

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function _assertClass(instance, klass) {
    if (!(instance instanceof klass)) {
        throw new Error(`expected instance of ${klass.name}`);
    }
}

function getArrayU64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getBigUint64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedBigUint64ArrayMemory0 = null;
function getBigUint64ArrayMemory0() {
    if (cachedBigUint64ArrayMemory0 === null || cachedBigUint64ArrayMemory0.byteLength === 0) {
        cachedBigUint64ArrayMemory0 = new BigUint64Array(wasm.memory.buffer);
    }
    return cachedBigUint64ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(bytes) {
    numBytesDecoded += bytes.length;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
        cachedTextDecoder.decode();
        numBytesDecoded = bytes.length;
    }
    return cachedTextDecoder.decode(bytes);
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedBigUint64ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

let __wbg_init_promise;
async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;
    if (__wbg_init_promise === undefined) {
        __wbg_init_promise = __wbg_init_once(module_or_path);
        __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
    }
    return __wbg_init_promise;
}

async function __wbg_init_once(module_or_path) {

    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('tacit_wallet_v2_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
