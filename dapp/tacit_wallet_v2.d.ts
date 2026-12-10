/* tslint:disable */
/* eslint-disable */

/**
 * An asset's terms: `new AssetTerms(asset, pool, shares)`, the asset's number (1 to 4) and its pool and shares as the last block left
 * them (its public words 13 and 14).
 */
export class AssetTerms {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The most shares `paid` units buy, less `slack_bps` of them.
     */
    bought(paid: bigint, slack_bps: bigint): bigint;
    /**
     * The fewest shares a fee must be to tip `tip` units, for a spend of notes or a deposit alone.
     */
    feeForTip(tip: bigint, of_notes: boolean): bigint | undefined;
    /**
     * The least fee a spend of the asset's notes pays, in shares.
     */
    leastFee(): bigint;
    constructor(asset: number, pool: bigint, shares: bigint);
    /**
     * The most units an exit of `shares` pays out.
     */
    paidOut(shares: bigint): bigint;
}

/**
 * A box's call as its owner signed it: the owner and the signature `complete` or `reclaim` takes beside the arguments the wallet
 * was given (for a completion, the refund, tip, tip address and time it is good until); a completion carries the deposit's proven
 * spend, whose body, shares and amount are the call's.
 */
export class BoxCall {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    owner(): Uint8Array;
    /**
     * r ‖ s ‖ v, as `ecrecover` takes it.
     */
    signature(): Uint8Array;
    /**
     * A completion's deposit, proven: `payload` queues its spend, and `body`, `depositShares` and `depositAmount` are the call's.
     */
    spent(): Spent | undefined;
}

/**
 * A proven spend: `payload` is everything a leader or the queue takes; a deposit's call arguments ride beside it.
 */
export class Spent {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The spend's body hash, which a deposit names.
     */
    body(): Uint8Array;
    depositAmount(): bigint | undefined;
    /**
     * For a deposit, the shares and amount `deposit(asset, shares, amount, body, refund)` takes.
     */
    depositShares(): bigint | undefined;
    payload(): Uint8Array;
}

export class Wallet {
    free(): void;
    [Symbol.dispose](): void;
    address(): string;
    /**
     * The asset's unspent shares, as a decimal string.
     */
    balance(asset: number): string;
    /**
     * The address of box `index` of `asset`: a wallet restored from its seed reads their balances (and code, which a used box has)
     * index by index to find its boxes, then `restoreCounters` past the last one found.
     */
    boxAt(index: number, asset: number): Uint8Array;
    /**
     * Completes box `index` of the terms' asset into a deposit of `amount` units for `shares`, less `fee` shares: the deposit,
     * proven, and the `complete` call its owner signed, good until `valid_until` (unix seconds). `refund` gets the deposit back if no
     * block takes it in. The box pays `tip` base units of the asset's token (1e-18 of a token) to `tip_to`, or to whoever sends the
     * call when `tip_to` is the zero address, so it must hold `amount` × 1e10 + `tip`.
     */
    completeBox(index: number, terms: AssetTerms, shares: bigint, amount: bigint, fee: bigint, refund: Uint8Array | number[], tip: bigint, tip_to: Uint8Array | number[], valid_until: bigint): BoxCall;
    /**
     * The counters to keep between sessions, `[next deposit nonce, next box index]`; `restoreCounters` takes them back.
     */
    counters(): BigUint64Array;
    /**
     * Deposits `amount` units of the terms' asset for `shares`, less `fee` shares, at the nonce the wallet's counter hands out,
     * proven; `refund` gets it back if no block takes it in.
     */
    deposit(terms: AssetTerms, shares: bigint, amount: bigint, fee: bigint, refund: Uint8Array | number[]): Spent;
    /**
     * Exits `shares` of the terms' asset to the Ethereum address `to`, paying `fee` shares, proven.
     */
    exit(terms: AssetTerms, to: Uint8Array | number[], shares: bigint, fee: bigint): Spent;
    /**
     * The `bind` call, which reveals the bind key and the nullifier key (never the spend secret). `elsewhere` is as `exodusCommitCalls` took it, and `reads` what each of those
     * deployments (this one too) says at one block its chain has settled, 45 bytes each: the chain id (u64 BE), the landing contract,
     * `commits(c)` for the commitment `exodusCommitCalls` sent there (u64 BE), the block's time (u64 BE) and `frozen()` (one byte, 0
     * or 1). It refuses until every commitment is mined in a block before the one read, this chain is frozen and its commitment is an
     * hour old.
     */
    exodusBindCall(to: Uint8Array | number[], elsewhere: Uint8Array | number[], reads: Uint8Array | number[]): Uint8Array;
    /**
     * Exodus (`TacitBlocksV2.freeze`): the `commit` call that commits to bind the wallet's notes to `to`. Commit on every deployment
     * the seed holds notes on before binding on any: binding reveals the bind key and nullifier key they all share (which
     * spend nothing, but link the seed's spends and open its other deployments' exodus to a copier who commits first).
     */
    exodusCommitCall(to: Uint8Array | number[]): Uint8Array;
    /**
     * The `commit` call for every deployment the seed's notes are on, as a JSON array of { chainId, to, data }: send each on chain
     * `chainId` to the landing contract `to` (this wallet's first). `elsewhere` is the other deployments, 108 bytes each: the chain
     * id (u64, big-endian), the landing contract and the tokens its `bind` refuses a payout to. Every one must be mined before binding on any (`exodusBindCall` checks).
     */
    exodusCommitCalls(to: Uint8Array | number[], elsewhere: Uint8Array | number[]): string;
    /**
     * The `exit` calls that pay out every unspent note, as a JSON array of hex calldata (each one at most five notes), from the
     * frozen state's bytes (the node's `GET /exodus`) and a witness for each nullifier (`exodus::WITNESS_LEN` bytes each, as the
     * node's `GET /exodus?nullifier=` gives it, in any order). The wallet must have scanned every block up to the frozen state.
     * `bound` is `bindings(owner).to` as read from the chain, and `to` the wallet's own address: with any other bound, it refuses.
     */
    exodusExitCalls(state: Uint8Array | number[], witnesses: Uint8Array | number[], bound: Uint8Array | number[], to: Uint8Array | number[]): string;
    /**
     * The nullifiers of the notes an exodus pays (every one worth something, spent or not by any node's say), 32 bytes each: the node's `GET /exodus?nullifier=`
     * gives each one's witness.
     */
    exodusNullifiers(): Uint8Array;
    height(): bigint;
    /**
     * Moves `shares` of the terms' asset to the successor chain at `to` as `note` there (32 bytes in the successor's format), paying
     * `fee` shares, proven.
     */
    migrate(terms: AssetTerms, to: Uint8Array | number[], note: Uint8Array | number[], shares: bigint, fee: bigint): Spent;
    /**
     * A new box of `asset` at the next index: its address, which anything may pay.
     */
    newBox(asset: number): Uint8Array;
    /**
     * A wallet from its 32-byte seed, for the landing contract at `lander` on chain `chain_id`, the tokens it holds (TAC, the TAC
     * it switches to, DAI, wstETH) and its boxes contract with that contract's `BOX_CODE_HASH`: none of its exits, refunds or
     * reclaims pays any of them.
     */
    constructor(seed: Uint8Array | number[], chain_id: bigint, lander: Uint8Array | number[], tac: Uint8Array | number[], switched_tac: Uint8Array | number[], dai: Uint8Array | number[], wsteth: Uint8Array | number[], boxes: Uint8Array | number[], box_code_hash: Uint8Array | number[]);
    /**
     * The wallet's notes as JSON: asset, value (a decimal string), position, leaf, the heights that made and spent it.
     */
    notes(): string;
    /**
     * Opens the notes the node is holding for this wallet before they land, without adding them to the wallet. The result is JSON so the
     * page can say that an incoming payment is on its way while preserving the ordinary scan as the source of spendable balance.
     */
    pendingNotes(leaves: Uint8Array | number[], memos: Uint8Array | number[]): string;
    /**
     * A deposit the landing contract holds pending, its 128-byte record: no deposit this wallet hands out names its body.
     */
    pending(record: Uint8Array | number[]): void;
    /**
     * The `reclaim` call of box `index` of `asset` its owner signed: the box's whole balance of `token` (zero: ETH) to `to`, good
     * until `valid_until`.
     */
    reclaimBox(index: number, asset: number, token: Uint8Array | number[], to: Uint8Array | number[], valid_until: bigint): BoxCall;
    restoreCounters(nonce: bigint, next_box: number): void;
    /**
     * Takes the next landed block: its leaves, memos, nullifiers and deposits as the landing contract's calldata carries them, and the
     * note root its `Landed` event names. Returns how many notes it found for the wallet.
     */
    scan(leaves: Uint8Array | number[], memos: Uint8Array | number[], nullifiers: Uint8Array | number[], deposits: Uint8Array | number[], root: Uint8Array | number[]): number;
    /**
     * Sends `value` shares of the terms' asset to the address `to` (its text), paying `fee` shares, proven.
     */
    send(terms: AssetTerms, to: string, value: bigint, fee: bigint): Spent;
    /**
     * The address's short form, to read out or type: a sender fetches the whole address and checks it (`shortAddressMatches`).
     */
    shortAddress(): string;
}

/**
 * The wallet's seed from the 32-byte root of the person's sign-in (`keys::seed_from_root`): a passkey's PQ ID root, or `signatureRoot`
 * of the identity message's signature. Never the earlier Tacit key: its public key is in every tacit1 address.
 */
export function seedFromRoot(root: Uint8Array | number[]): Uint8Array;

/**
 * Whether the whole address `address` is the one the short form `short` names: a sender takes a fetched address only when this holds.
 */
export function shortAddressMatches(short: string, address: string): boolean;

/**
 * The short form of a whole address (`Address::encode_short`).
 */
export function shortAddressOf(address: string): string;

/**
 * The root of a sign-in made with a wallet's signature of the Tacit identity message, its 65 bytes with v 27 or 28
 * (`keys::signature_root`). Take it before the signature's bytes are cleared.
 */
export function signatureRoot(signature: Uint8Array | number[]): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_assetterms_free: (a: number, b: number) => void;
    readonly __wbg_boxcall_free: (a: number, b: number) => void;
    readonly __wbg_spent_free: (a: number, b: number) => void;
    readonly __wbg_wallet_free: (a: number, b: number) => void;
    readonly assetterms_bought: (a: number, b: bigint, c: bigint) => bigint;
    readonly assetterms_feeForTip: (a: number, b: bigint, c: number) => [number, bigint];
    readonly assetterms_leastFee: (a: number) => bigint;
    readonly assetterms_new: (a: number, b: bigint, c: bigint) => [number, number, number];
    readonly assetterms_paidOut: (a: number, b: bigint) => bigint;
    readonly boxcall_owner: (a: number) => [number, number];
    readonly boxcall_signature: (a: number) => [number, number];
    readonly boxcall_spent: (a: number) => number;
    readonly seedFromRoot: (a: number, b: number) => [number, number, number, number];
    readonly shortAddressMatches: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly shortAddressOf: (a: number, b: number) => [number, number, number, number];
    readonly signatureRoot: (a: number, b: number) => [number, number, number, number];
    readonly spent_body: (a: number) => [number, number];
    readonly spent_depositAmount: (a: number) => [number, bigint];
    readonly spent_depositShares: (a: number) => [number, bigint];
    readonly spent_payload: (a: number) => [number, number];
    readonly wallet_address: (a: number) => [number, number];
    readonly wallet_balance: (a: number, b: number) => [number, number];
    readonly wallet_boxAt: (a: number, b: number, c: number) => [number, number, number, number];
    readonly wallet_completeBox: (a: number, b: number, c: number, d: bigint, e: bigint, f: bigint, g: number, h: number, i: bigint, j: bigint, k: number, l: number, m: bigint) => [number, number, number];
    readonly wallet_counters: (a: number) => [number, number];
    readonly wallet_deposit: (a: number, b: number, c: bigint, d: bigint, e: bigint, f: number, g: number) => [number, number, number];
    readonly wallet_exit: (a: number, b: number, c: number, d: number, e: bigint, f: bigint) => [number, number, number];
    readonly wallet_exodusBindCall: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly wallet_exodusCommitCall: (a: number, b: number, c: number) => [number, number, number, number];
    readonly wallet_exodusCommitCalls: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly wallet_exodusExitCalls: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly wallet_exodusNullifiers: (a: number) => [number, number];
    readonly wallet_height: (a: number) => bigint;
    readonly wallet_migrate: (a: number, b: number, c: number, d: number, e: number, f: number, g: bigint, h: bigint) => [number, number, number];
    readonly wallet_new: (a: number, b: number, c: bigint, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number) => [number, number, number];
    readonly wallet_newBox: (a: number, b: number) => [number, number, number, number];
    readonly wallet_notes: (a: number) => [number, number];
    readonly wallet_pending: (a: number, b: number, c: number) => [number, number];
    readonly wallet_pendingNotes: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly wallet_reclaimBox: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: bigint) => [number, number, number];
    readonly wallet_restoreCounters: (a: number, b: bigint, c: number) => void;
    readonly wallet_scan: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number];
    readonly wallet_send: (a: number, b: number, c: number, d: number, e: bigint, f: bigint) => [number, number, number];
    readonly wallet_shortAddress: (a: number) => [number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
