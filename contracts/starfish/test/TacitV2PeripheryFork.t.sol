// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {TacitV2Boxes, ILiveTacitChain} from "../src/TacitV2Boxes.sol";
import {TacitV2Zap} from "../src/TacitV2Zap.sol";
import {AcceptingVerifier, NoTurns, Signatures, IBalance} from "./TacitV2PeripheryMocks.sol";
import {CompleteV1Migration} from "../script/CompleteV1Migration.s.sol";

/// The v1 EVM pool (TacitEvmPool, ETH), as a withdrawal calls it.
interface IEvmPool {
    function VERIFIER() external view returns (address);
    function ASSET_FIELD() external view returns (uint256);
    function root() external view returns (bytes32);
    function transact(
        uint256[2] calldata pA,
        uint256[2][2] calldata pB,
        uint256[2] calldata pC,
        uint256[11] calldata publicInputs,
        address recipient,
        int256 extAmount,
        address relayer,
        uint256 fee,
        bytes calldata memo0,
        bytes calldata memo1
    ) external payable;
}

/// The confidential pool (V1), tETH's home.
interface IConfidentialPool {
    function currentRoot() external view returns (bytes32);
    function settle(bytes calldata publicValues, bytes calldata proofBytes, bytes[] calldata memos) external;
    function assets(bytes32 assetId)
        external
        view
        returns (bool registered, address underlying, uint256 unitScale, bytes32 crossChainLink, bool poolMinted, uint8 decimals);
    function canonicalTokenFor(bytes32 assetId) external view returns (address);
}

/// The live Tacit chain (TacitBlocks).
interface ILiveChain {
    struct Lists {
        bytes leaves;
        bytes memos;
        bytes32[] nullifiers;
        bytes32[] anchors;
        bytes deposits;
        bytes exits;
        bytes hops;
        bytes claims;
        bytes blobs;
        bytes migrations;
        bytes migrationTotals;
    }

    function VERIFIER() external view returns (address);
    function TAC_ASSET() external view returns (bytes32);
    function SPEND_VK() external view returns (bytes32);
    function WINDOW() external view returns (uint256);
    function state() external view returns (bytes32);
    function noteRoot() external view returns (bytes32);
    function lastLanded() external view returns (uint64);
    function queued() external view returns (uint64);
    function queueHash(uint256 i) external view returns (bytes32);
    function inChain() external view returns (uint256);
    function shares() external view returns (uint64);
    function owed(address to) external view returns (uint256);
    function land(bytes calldata publicValues, bytes calldata proof, Lists calldata lists) external;
    function withdraw(address to) external;
}

interface ITacMinter {
    function mint(address to, uint256 amount) external;
}

/// A withdrawal in the confidential pool's settle public values.
struct V1Withdrawal {
    bytes32 assetId;
    address recipient;
    uint256 value;
}

/// The confidential pool's settle public values, field for field as its `settle` decodes them (contracts/src/ConfidentialPool.sol,
/// `PublicValues`). Only the nullifiers and the withdrawal are filled here, and an empty list encodes alike whatever its element type,
/// so the lists of structs left empty are written as bytes32[].
struct V1PublicValues {
    uint16 version;
    bytes32 chainBinding;
    bytes32 spendRoot;
    bytes32[] nullifiers;
    bytes32[] leaves;
    bytes32[] depositsConsumed;
    V1Withdrawal[] withdrawals;
    bytes32[] fees;
    bytes32[] bitcoinBurnsConsumed;
    bytes32[] crossOuts;
    bytes32[] bitcoinRootsUsed;
    bytes32 bitcoinSpentRoot;
    bytes32 bitcoinBurnRoot;
    bytes32[] swaps;
    bytes32[] liquidity;
    uint64 deadline;
    bytes32 lockSetRoot;
    bytes32[] lockLeaves;
    bytes32[] lockNullifiers;
    bytes32[] adaptorClaimS;
    uint64 refundNotBefore;
    bytes32 cdpPositionRoot;
    bytes32[] cdpMints;
    bytes32[] cdpCloses;
    bytes32[] cdpLiquidations;
    bytes32[] cdpTopups;
    bytes32[] cbtcMints;
    bytes32 memoRoot;
    bytes32[] bitcoinConsumedSources;
    bytes32[] bitcoinBurnIdsConsumed;
    bytes32[] harvestActionIds;
}

/// On a mainnet fork (`forge test --match-path test/TacitV2PeripheryFork.t.sol --fork-url https://ethereum-rpc.publicnode.com`;
/// skipped without one): the zap against the real DAI, wstETH and TAC permits, Permit2 and Lido's staking; and each v1 payout (a
/// withdrawal from the v1 EVM pool, a tETH withdrawal from the confidential pool, an exit from the live Tacit chain) paying a box
/// that then completes, with its owner's signature, into a v2 deployed here with stub verifiers; the keeper script completes boxes
/// from the signed completion. The v1 contracts run as deployed, with only their proof checks stubbed (`vm.etch` of the verifier
/// each calls): a real proof needs a note and its owner's key.
contract TacitV2PeripheryForkTest is Signatures {
    address constant TAC = 0xA1313eb9f3A445606D9583bcAc3ebeB56a858279;
    address constant DAI = 0x6B175474E89094C44Da98b954EedeAC495271d0F;
    address constant WSTETH = 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant V1_POOL = 0x000000000Ed1eabD231Be41d93b719056F7febFC;
    address constant EVM_POOL = 0x000000c2A20657CE25f2Ba99737933D031AFBEE9;
    address constant LIVE = 0x00000000000A9147fFd8d41D152d730cA5F84E6c;
    address constant SP1_VERIFIER = 0xb69f2584CBcFf99a58C4e7002E8b89Af54a6f4e2;
    bytes32 constant TETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;
    uint256 constant P = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    uint256 constant UNIT = 1e10;
    uint256 constant NONE = type(uint256).max;
    bytes32 constant ETH_ASSET = bytes32(uint256(1));
    bytes32 constant TAC_ASSET = bytes32(uint256(2));
    bytes32 constant DAI_ASSET = bytes32(uint256(3));
    bytes32 constant WST_ASSET = bytes32(uint256(4));

    uint256 alicePk = uint256(keccak256("tacit-v2-periphery-fork-alice"));
    address alice;
    /// The owners of the boxes v1 payouts pay: keys a wallet derives from its seed and the box's index.
    uint256 ownerPk = uint256(keccak256("tacit-v2-periphery-fork-box-0"));
    uint256 secondPk = uint256(keccak256("tacit-v2-periphery-fork-box-1"));
    address refund = makeAddr("refund");
    address keeper = makeAddr("keeper");
    address relayer = makeAddr("relayer");

    TacitBlocksV2 chain;
    TacitV2Zap zap;
    TacitV2Boxes boxes;
    uint256 bodies;

    function setUp() public {
        if (block.chainid != 1) {
            vm.skip(true);
            return;
        }
        address[] memory set = new address[](2);
        set[0] = address(new AcceptingVerifier());
        set[1] = address(new AcceptingVerifier());
        chain = new TacitBlocksV2(
            set, makeAddr("gov"), bytes32(uint256(0x5bd)), new NoTurns(), 600, 10 minutes, TAC, DAI, WSTETH, bytes32(uint256(0xe0)),
            [NONE, NONE, NONE, NONE], bytes32(0), ITacitV2Hasher(address(new TacitV2Hasher())), 0, 0);
        zap = new TacitV2Zap(chain, PERMIT2);
        boxes = new TacitV2Boxes(chain, ILiveTacitChain(LIVE));
        alice = vm.addr(alicePk);
        deal(DAI, alice, 100_000e18);
        deal(WSTETH, alice, 100e18);
        vm.prank(V1_POOL); // TAC's minter
        ITacMinter(TAC).mint(alice, 100_000e18);
        vm.deal(alice, 100 ether);
    }

    // ── the zap ──

    function _d(bytes32 asset, uint256 amount) internal returns (TacitV2Zap.Deposit memory) {
        return TacitV2Zap.Deposit(asset, amount, amount, bytes32(++bodies), refund);
    }

    /// The deposit is pending for the wallet's refund address, the chain holds `held` of the token, and the zap holds nothing and
    /// allows the chain nothing.
    function _deposited(TacitV2Zap.Deposit memory d, address token, uint256 held) internal view {
        (address r,,) = chain.pending(chain.depositKey(d.asset, d.shares, d.amount, d.body, d.refund));
        assertEq(r, refund, "pending, reclaimable by the refund address");
        assertEq(IBalance(token).balanceOf(address(chain)), held);
        assertEq(IBalance(token).balanceOf(address(zap)), 0, "the zap holds nothing");
        assertEq(IBalance(token).allowance(address(zap), address(chain)), 0, "and allows the chain nothing");
        assertEq(address(zap).balance, 0);
    }

    function test_fork_daiPermit() public {
        TacitV2Zap.Deposit memory d = _d(DAI_ASSET, 1e11); // 1,000 DAI
        uint256 expiry = block.timestamp + 1 hours;
        (uint256 n, uint8 v, bytes32 r, bytes32 s) = _daiPermit(DAI, alicePk, address(zap), expiry);
        uint256 before = IBalance(DAI).balanceOf(alice);
        vm.prank(alice);
        zap.depositWithDaiPermit(d, n, expiry, v, r, s);
        _deposited(d, DAI, 1e11 * UNIT);
        assertEq(before - IBalance(DAI).balanceOf(alice), 1e11 * UNIT);
        // the permit was spent; a second deposit goes through on the allowance it left (DAI's permit allows everything)
        TacitV2Zap.Deposit memory e = _d(DAI_ASSET, 1e9);
        vm.prank(alice);
        zap.depositWithDaiPermit(e, n, expiry, v, r, s);
        _deposited(e, DAI, 1e11 * UNIT + 1e9 * UNIT);
    }

    function test_fork_eip2612PermitsOfWstethAndTac() public {
        address[2] memory tokens = [WSTETH, TAC];
        bytes32[2] memory assets = [WST_ASSET, TAC_ASSET];
        uint256[2] memory amounts = [uint256(2e8), 5e10]; // 2 wstETH, 500 TAC
        for (uint256 k; k < 2; ++k) {
            TacitV2Zap.Deposit memory d = _d(assets[k], amounts[k]);
            uint256 dl = block.timestamp + 1 hours;
            (uint8 v, bytes32 r, bytes32 s) = _permit2612(tokens[k], alicePk, address(zap), amounts[k] * UNIT, dl);
            vm.prank(alice);
            zap.depositWithPermit(d, dl, v, r, s);
            _deposited(d, tokens[k], amounts[k] * UNIT);
            assertEq(IBalance(tokens[k]).allowance(alice, address(zap)), 0, "the permit allowed exactly the deposit");
        }
    }

    function test_fork_permit2() public {
        // TAC gives Permit2 a standing allowance (Solady's ERC-20): nothing to approve. DAI and wstETH approve Permit2 once.
        assertEq(IBalance(TAC).allowance(alice, PERMIT2), type(uint256).max);
        vm.startPrank(alice);
        (bool ok,) = DAI.call(abi.encodeWithSignature("approve(address,uint256)", PERMIT2, type(uint256).max));
        assertTrue(ok);
        (ok,) = WSTETH.call(abi.encodeWithSignature("approve(address,uint256)", PERMIT2, type(uint256).max));
        assertTrue(ok);
        vm.stopPrank();
        address[3] memory tokens = [TAC, DAI, WSTETH];
        bytes32[3] memory assets = [TAC_ASSET, DAI_ASSET, WST_ASSET];
        uint256[3] memory amounts = [uint256(3e10), 3e10, 3e7];
        for (uint256 k; k < 3; ++k) {
            TacitV2Zap.Deposit memory d = _d(assets[k], amounts[k]);
            uint256 dl = block.timestamp + 1 hours;
            bytes memory sig = _permit2Sig(PERMIT2, alicePk, tokens[k], amounts[k] * UNIT, address(zap), 1000 + k, dl);
            vm.prank(keeper); // Permit2 checks the signature against the zap's caller as owner
            vm.expectRevert();
            zap.depositWithPermit2(d, 1000 + k, dl, sig);
            vm.prank(alice);
            zap.depositWithPermit2(d, 1000 + k, dl, sig);
            _deposited(d, tokens[k], amounts[k] * UNIT);
        }
    }

    function test_fork_ethStakedIntoWsteth() public {
        emit log_named_uint("fork block", block.number);
        uint256 amount = 5e7; // 0.5 wstETH
        uint256 cost = zap.wstethCost(amount);
        TacitV2Zap.Deposit memory d = _d(WST_ASSET, amount);
        // the cost is the least: Lido's share count rounds down, so a wei less mints less than the deposit
        vm.prank(alice);
        vm.expectRevert(TacitV2Zap.ShortWsteth.selector);
        zap.depositEthAsWsteth{value: cost - 1}(d);
        vm.prank(alice);
        zap.depositEthAsWsteth{value: cost}(d);
        _deposited(d, WSTETH, amount * UNIT);
        uint256 dust = IBalance(WSTETH).balanceOf(refund);
        assertLe(dust, 2, "at the cost, at most rounding is left over");
        // more than it costs: what is minted above the deposit goes to the refund address
        TacitV2Zap.Deposit memory e = _d(WST_ASSET, amount);
        vm.prank(alice);
        zap.depositEthAsWsteth{value: cost + 0.01 ether}(e);
        _deposited(e, WSTETH, 2 * amount * UNIT);
        uint256 back = IBalance(WSTETH).balanceOf(refund) - dust;
        assertApproxEqRel(back, 0.01 ether * amount * UNIT / cost, 1e15, "the rest, as wstETH");
    }

    // ── moving in from v1 ──

    /// The owner's signature (key `pk`) of a completion of its box of `asset` into the deposit (asset, amount, amount, body,
    /// refund) with `tip` to `tipTo`, good until `until`.
    function _sign(uint256 pk, bytes32 asset, uint256 amount, bytes32 body, uint256 tip, address tipTo, uint64 until)
        internal
        view
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, boxes.completeDigest(vm.addr(pk), asset, amount, amount, body, refund, tip, tipTo, until));
        return abi.encodePacked(r, s, v);
    }

    /// The keeper sends such a completion, good for three days.
    function _complete(uint256 pk, bytes32 asset, uint256 amount, bytes32 body, uint256 tip, address tipTo) internal {
        uint64 until = uint64(block.timestamp + 3 days);
        bytes memory sig = _sign(pk, asset, amount, body, tip, tipTo, until);
        address owner = vm.addr(pk);
        vm.prank(keeper);
        boxes.complete(asset, owner, amount, amount, body, refund, tip, tipTo, until, sig);
    }

    function _pendingRefund(bytes32 asset, uint256 shares, bytes32 body, uint256 amount) internal view returns (address r) {
        (r,,) = chain.pending(chain.depositKey(asset, shares, amount, body, refund));
    }

    /// A withdrawal from the live v1 EVM pool of `amount` wei to `to`, paying `fee` to the relayer: the pool's own `transact`, with
    /// its Groth16 check made to accept (the proof binds recipient, amount, relayer and fee through `extDataHash`).
    function _evmPoolWithdrawal(address to, uint256 amount, uint256 fee) internal {
        IEvmPool pool = IEvmPool(EVM_POOL);
        vm.etch(pool.VERIFIER(), hex"600160005260206000f3"); // returns true
        int256 ext = -int256(amount);
        uint256[11] memory pi;
        pi[0] = uint256(pool.root()); // a known root; no outputs, so nothing is inserted
        pi[1] = pi[0];
        pi[4] = P - (amount + fee); // publicAmount: extAmount - fee, mod P
        pi[5] = uint256(keccak256(abi.encode(uint256(1), EVM_POOL, to, ext, relayer, fee, keccak256(""), keccak256("")))) % P;
        pi[6] = pool.ASSET_FIELD();
        pi[7] = uint256(keccak256(abi.encode("tacit-v2-fork-nullifier", to, amount))) % P;
        uint256[2] memory a;
        uint256[2][2] memory b;
        uint256[2] memory c;
        vm.prank(relayer);
        pool.transact(a, b, c, pi, to, ext, relayer, fee, "", "");
    }

    function test_fork_evmPoolEthWithdrawalPaysABoxThatCompletes() public {
        // 0.2 ETH into v2 and 0.0001 ETH for whoever completes the box
        bytes32 body = bytes32(uint256(0xe1));
        address box = boxes.boxOf(ETH_ASSET, vm.addr(ownerPk));
        uint256 poolBefore = EVM_POOL.balance;
        uint256 relayerBefore = relayer.balance;
        _evmPoolWithdrawal(box, 0.2001 ether, 0.0002 ether);
        assertEq(box.balance, 0.2001 ether, "the withdrawal paid the box");
        assertEq(relayer.balance - relayerBefore, 0.0002 ether);
        assertEq(poolBefore - EVM_POOL.balance, 0.2003 ether);
        uint256 keeperBefore = keeper.balance;
        _complete(ownerPk, ETH_ASSET, 2e7, body, 0.0001 ether, address(0));
        assertEq(_pendingRefund(ETH_ASSET, 2e7, body, 2e7), refund);
        assertEq(address(chain).balance, 0.2 ether);
        assertEq(keeper.balance - keeperBefore, 0.0001 ether, "the tip the owner signed");
        assertEq(box.balance, 0);
    }

    /// A tETH withdrawal of `value` units to `to` from the live confidential pool: its own `settle`, with the SP1 check made to accept.
    function _tethWithdrawal(address to, uint256 value) internal {
        vm.etch(SP1_VERIFIER, hex"00"); // verifyProof returns
        V1PublicValues memory pv;
        pv.version = 1;
        pv.chainBinding = keccak256(abi.encodePacked(uint256(1), V1_POOL));
        pv.spendRoot = IConfidentialPool(V1_POOL).currentRoot();
        pv.nullifiers = new bytes32[](1);
        pv.nullifiers[0] = keccak256(abi.encode("tacit-v2-fork-teth-nullifier", to, value));
        pv.withdrawals = new V1Withdrawal[](1);
        pv.withdrawals[0] = V1Withdrawal(TETH, to, value);
        vm.prank(relayer);
        IConfidentialPool(V1_POOL).settle(abi.encode(pv), "", new bytes[](0));
    }

    function test_fork_tethWithdrawalPaysABoxThatCompletes() public {
        // tETH: the confidential pool's native ETH, registered with no token, 1e10 wei a unit (v2's unit of ETH too)
        (bool registered, address underlying, uint256 unitScale,, bool poolMinted, uint8 decimals) = IConfidentialPool(V1_POOL).assets(TETH);
        assertTrue(registered);
        assertEq(underlying, address(0), "native ETH");
        assertEq(unitScale, UNIT);
        assertFalse(poolMinted);
        assertEq(decimals, 18);
        assertEq(IConfidentialPool(V1_POOL).canonicalTokenFor(TETH), address(0), "no tETH token");
        // 0.05 ETH into v2, and 0.0005 ETH for whoever completes the box
        bytes32 body = bytes32(uint256(0x7e7));
        address box = boxes.boxOf(ETH_ASSET, vm.addr(ownerPk));
        uint256 v1Before = V1_POOL.balance;
        _tethWithdrawal(box, 5e6 + 0.0005 ether / UNIT);
        assertEq(box.balance, 0.0505 ether, "the withdrawal paid the box in ETH");
        assertEq(v1Before - V1_POOL.balance, 0.0505 ether);
        uint256 keeperBefore = keeper.balance;
        _complete(ownerPk, ETH_ASSET, 5e6, body, 0.0005 ether, address(0));
        assertEq(_pendingRefund(ETH_ASSET, 5e6, body, 5e6), refund);
        assertEq(address(chain).balance, 0.05 ether);
        assertEq(keeper.balance - keeperBefore, 0.0005 ether, "the tip the owner signed");
        assertEq(box.balance, 0);
    }

    /// Lands a block on the live Tacit chain with one exit of `out` units to `to`: its own `land`, with the SP1 check made to accept
    /// and the lists and words a block with that exit alone publishes.
    function _liveExit(address to, uint256 out) internal {
        ILiveChain l = ILiveChain(LIVE);
        vm.etch(SP1_VERIFIER, hex"00");
        // after WINDOW with no block anyone may land
        uint256 t = block.timestamp;
        uint256 open = uint256(l.lastLanded()) + l.WINDOW();
        if (t < open) {
            t = open;
            vm.warp(t);
        }
        bytes memory exits = abi.encode(l.TAC_ASSET(), out, uint256(uint160(to)));
        bytes32[19] memory w;
        w[0] = l.state();
        w[1] = keccak256(abi.encode(w[0], "fork"));
        w[2] = l.noteRoot();
        w[3] = keccak256(abi.encode(w[2], "fork"));
        w[4] = _lh(1, 0, "");
        w[5] = _lh(2, 0, "");
        w[6] = _lh(3, 0, "");
        w[7] = _lh(4, 0, "");
        w[8] = _lh(5, 1, exits);
        w[9] = l.SPEND_VK();
        uint256 q = l.queued();
        w[10] = bytes32(q);
        w[11] = l.queueHash(q);
        w[12] = _lh(6, 0, "");
        w[13] = _lh(7, 0, "");
        w[14] = bytes32(t);
        w[16] = _lh(8, 0, "");
        w[17] = _lh(9, 0, "");
        w[18] = bytes32(((l.inChain() - out) << 64) | uint256(l.shares()));
        ILiveChain.Lists memory lists;
        lists.exits = exits;
        l.land(abi.encode(w), "", lists);
    }

    function _lh(uint8 tag, uint256 count, bytes memory items) internal pure returns (bytes32) {
        return sha256(abi.encodePacked("tacit-block-list-v1", tag, uint64(count), items));
    }

    function test_fork_liveChainTacExitPaysABoxThatCompletes() public {
        ILiveChain l = ILiveChain(LIVE);
        assertEq(l.VERIFIER(), SP1_VERIFIER);
        uint256 liveBefore = IBalance(TAC).balanceOf(LIVE);
        // the exit lands, anyone sends its credit on, and anyone completes the box
        bytes32 body = bytes32(uint256(0x7ac));
        address box = boxes.boxOf(TAC_ASSET, vm.addr(ownerPk));
        _liveExit(box, 1e10); // 100 TAC
        assertEq(l.owed(box), 1e10 * UNIT, "the exit credited the box");
        l.withdraw(box);
        _complete(ownerPk, TAC_ASSET, 1e10, body, 0, address(0));
        assertEq(_pendingRefund(TAC_ASSET, 1e10, body, 1e10), refund);
        assertEq(IBalance(TAC).balanceOf(address(chain)), 1e10 * UNIT);
        // or the completion sends the credit on itself: one call collects it, makes the deposit and pays the tip
        bytes32 body2 = bytes32(uint256(0x7ad));
        address box2 = boxes.boxOf(TAC_ASSET, vm.addr(secondPk));
        _liveExit(box2, 2e10 + 1e8); // 200 TAC and 1 TAC for the keeper
        uint256 keeperBefore = IBalance(TAC).balanceOf(keeper);
        _complete(secondPk, TAC_ASSET, 2e10, body2, 1e18, address(0));
        assertEq(l.owed(box2), 0, "the credit was sent on");
        assertEq(_pendingRefund(TAC_ASSET, 2e10, body2, 2e10), refund);
        assertEq(IBalance(TAC).balanceOf(keeper) - keeperBefore, 1e18, "the tip the owner signed");
        assertEq(IBalance(TAC).balanceOf(address(chain)), 3e10 * UNIT);
        assertEq(IBalance(TAC).balanceOf(box2), 0);
        assertEq(liveBefore - IBalance(TAC).balanceOf(LIVE), 3e10 * UNIT + 1e18, "the live chain paid the exits and nothing more");
    }

    /// The keeper script completes a box from the owner's signed completion alone: a TAC box an exit from the live chain paid (the
    /// completion sends the credit on), and an ETH box a tETH withdrawal paid, its tip to the address the owner named.
    function test_fork_theKeeperScriptCompletesBoxes() public {
        bytes32 body = bytes32(uint256(0x5c1));
        address owner = vm.addr(ownerPk);
        _liveExit(boxes.boxOf(TAC_ASSET, owner), 4e9);
        uint64 until = uint64(block.timestamp + 3 days);
        vm.setEnv("BOXES", vm.toString(address(boxes)));
        vm.setEnv("ASSET", "2");
        vm.setEnv("OWNER", vm.toString(owner));
        vm.setEnv("SHARES", "4000000000");
        vm.setEnv("AMOUNT", "4000000000");
        vm.setEnv("BODY", vm.toString(body));
        vm.setEnv("REFUND", vm.toString(refund));
        vm.setEnv("TIP", "0");
        vm.setEnv("TIP_TO", vm.toString(address(0)));
        vm.setEnv("VALID_UNTIL", vm.toString(uint256(until)));
        vm.setEnv("SIGNATURE", vm.toString(_sign(ownerPk, TAC_ASSET, 4e9, body, 0, address(0), until)));
        new CompleteV1Migration().run();
        assertEq(_pendingRefund(TAC_ASSET, 4e9, body, 4e9), refund);
        assertEq(ILiveChain(LIVE).owed(boxes.boxOf(TAC_ASSET, owner)), 0, "the credit was sent on");
        // an ETH box a tETH withdrawal paid, the tip to the keeper the owner named
        bytes32 body2 = bytes32(uint256(0x5c2));
        _tethWithdrawal(boxes.boxOf(ETH_ASSET, owner), 3e6 + 0.0001 ether / UNIT);
        uint256 keeperBefore = keeper.balance;
        vm.setEnv("ASSET", "1");
        vm.setEnv("SHARES", "3000000");
        vm.setEnv("AMOUNT", "3000000");
        vm.setEnv("BODY", vm.toString(body2));
        vm.setEnv("TIP", "100000000000000");
        vm.setEnv("TIP_TO", vm.toString(keeper));
        vm.setEnv("SIGNATURE", vm.toString(_sign(ownerPk, ETH_ASSET, 3e6, body2, 0.0001 ether, keeper, until)));
        new CompleteV1Migration().run();
        assertEq(_pendingRefund(ETH_ASSET, 3e6, body2, 3e6), refund);
        assertEq(keeper.balance - keeperBefore, 0.0001 ether);
    }
}
