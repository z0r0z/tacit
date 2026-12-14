// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ConfidentialPoolS, ISP1Verifier} from "../src/ConfidentialPoolS.sol";
import {ERC20} from "solady/tokens/ERC20.sol";

contract SMockToken is ERC20 {
    uint8 internal immutable D;

    constructor(uint8 d) {
        D = d;
    }

    function name() public pure override returns (string memory) {
        return "S Mock";
    }

    function symbol() public pure override returns (string memory) {
        return "SMK";
    }

    function decimals() public view override returns (uint8) {
        return D;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract SMockVerifier is ISP1Verifier {
    function verifyProof(bytes32, bytes calldata, bytes calldata) external pure {}
}

contract SMockRelay {
    bytes32 public tip;
    mapping(bytes32 => bytes32) public blockParent;
    mapping(bytes32 => uint256) public blockHeight;

    constructor(bytes32 t) {
        tip = t;
        blockHeight[t] = 1_000_000;
    }

    function setTip(bytes32 t) external {
        tip = t;
    }

    function setParent(bytes32 child, bytes32 parent) external {
        blockParent[child] = parent;
        blockHeight[child] = blockHeight[parent] + 1;
    }
}

/// Pins the successor pool "S": an independent lineage (no predecessor, no factory, no steward), every asset id scoped
/// to THIS pool (so a burn aimed at another pool's id reverts instead of draining it), native ETH registered in the
/// constructor under its scoped id, and a cross-out only for an id this pool registered.
contract ConfidentialPoolSTest is Test {
    ConfidentialPoolS pool;
    SMockVerifier verifier;
    SMockRelay relay;
    SMockToken token;

    address constant USER = address(0xA11CE);
    bytes32 constant VKEY = bytes32(uint256(0xABCD));
    bytes32 constant RELAY_VKEY = bytes32(uint256(0xBEEF));
    bytes32 constant ANCHOR = bytes32(uint256(0xB17C0));
    bytes32 constant GENESIS_DIGEST = 0x76cd653a3e997bc0fc0c36f6f678ca61438819ca0e34ed3e3125329350239ce5;

    function setUp() public {
        vm.chainId(1);
        verifier = new SMockVerifier();
        relay = new SMockRelay(ANCHOR);
        pool = _deploy();
        token = new SMockToken(18);
        token.mint(USER, 1_000 ether);
        vm.prank(USER);
        token.approve(address(pool), type(uint256).max);
    }

    function _deploy() internal returns (ConfidentialPoolS) {
        return new ConfidentialPoolS(address(verifier), VKEY, RELAY_VKEY, address(relay), ANCHOR, 6, bytes32(0), address(0));
    }

    function _scoped(address p, address underlying) internal view returns (bytes32) {
        return sha256(abi.encodePacked("tacit-evm-token-v2", uint64(block.chainid), p, underlying));
    }

    function _asset(bytes32 id)
        internal
        view
        returns (bool registered, address underlying, uint256 unitScale, bytes32 link, bool poolMinted, uint8 decimals)
    {
        return pool.assets(id);
    }

    function _digest(ConfidentialPoolS p) internal view returns (bytes32) {
        return vm.load(address(p), bytes32(uint256(81))); // knownReflectionDigest, a guest-pinned slot
    }

    // ───────── genesis ─────────

    function test_zeroResumeDigestStartsFromTheGenesisDigest() public view {
        assertEq(_digest(pool), GENESIS_DIGEST, "a zero resume digest must default to the height-0 genesis");
    }

    function test_midStreamResumeDigestIsKept() public {
        bytes32 d = keccak256("empty@H");
        ConfidentialPoolS p =
            new ConfidentialPoolS(address(verifier), VKEY, RELAY_VKEY, address(relay), ANCHOR, 6, d, address(0));
        assertEq(_digest(p), d);
    }

    // ───────── scoped ids ─────────

    function test_ethIsRegisteredInTheConstructorUnderItsScopedId() public view {
        bytes32 id = _scoped(address(pool), address(0));
        (bool registered, address underlying, uint256 unitScale, bytes32 link, bool poolMinted, uint8 dec) = _asset(id);
        assertTrue(registered, "ETH registered at construction");
        assertEq(underlying, address(0));
        assertEq(unitScale, 1e10, "8 Tacit decimals over 18");
        assertEq(link, bytes32(0), "no cross-chain link: S pins none");
        assertFalse(poolMinted);
        assertEq(dec, 18);
    }

    function test_theSharedTethIdIsNotRegistered() public view {
        bytes32 shared = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;
        (bool registered,,,,,) = _asset(shared);
        assertFalse(registered, "S must not honour v1's shared tETH id: old tETH redeems only at its own pool");
    }

    function test_erc20IdIsScopedToThePool() public {
        bytes32 id = pool.registerWrappedAuto(address(token), bytes32(0));
        assertEq(id, _scoped(address(pool), address(token)));
        (bool registered, address underlying, uint256 unitScale,,, uint8 dec) = _asset(id);
        assertTrue(registered);
        assertEq(underlying, address(token));
        assertEq(unitScale, 1e10);
        assertEq(dec, 18);
        // v1's unscoped derivation must NOT be the id
        bytes32 v1 = sha256(abi.encodePacked("tacit-evm-token-v1", uint64(block.chainid), address(token)));
        assertTrue(id != v1);
    }

    /// The same two values the dapp's resolver test pins (tests/cross-chain-asset-resolver.mjs): chain 1, pool 0x5e..5e, token 0xab..ab.
    function test_scopedIdKnownAnswer() public pure {
        address p = address(0x5e5E5e5e5E5e5E5E5e5E5E5e5e5E5E5E5e5E5E5e);
        assertEq(
            sha256(abi.encodePacked("tacit-evm-token-v2", uint64(1), p, address(0xABaBaBaBABabABabAbAbABAbABabababaBaBABaB))),
            0x955dacdf23270c080a46cab15e6f0cf81aa1d522a442035317b650114b71a301
        );
        assertEq(
            sha256(abi.encodePacked("tacit-evm-token-v2", uint64(1), p, address(0))),
            0x0f70c2aba453dff075c0dca4505334c4ee74df473f9e2942f552ff7f72a6ae2b
        );
    }

    function test_theSameTokenGetsADifferentIdInAnotherPool() public {
        ConfidentialPoolS other = _deploy();
        bytes32 a = pool.registerWrappedAuto(address(token), bytes32(0));
        bytes32 b = other.registerWrappedAuto(address(token), bytes32(0));
        assertTrue(a != b, "a burn aimed at the other pool's id must not match this pool");
        // and the other pool's ETH id differs too
        assertTrue(_scoped(address(pool), address(0)) != _scoped(address(other), address(0)));
    }

    function test_aSecondRegistrationOfTheSameTokenReverts() public {
        pool.registerWrappedAuto(address(token), bytes32(0));
        vm.expectRevert();
        pool.registerWrappedAuto(address(token), bytes32(0));
    }

    function test_aSecondNativeEthRegistrationReverts() public {
        vm.expectRevert();
        pool.registerWrapped(address(0), 1e10, bytes32(0), "Ether", "ETH", 18);
    }

    function test_anEscrowAssetCannotClaimACrossChainLink() public {
        vm.expectRevert(ConfidentialPoolS.CrossChainEscrow.selector);
        pool.registerWrappedAuto(address(token), keccak256("link"));
        vm.expectRevert(ConfidentialPoolS.CrossChainEscrow.selector);
        pool.registerWrapped(address(0), 1e10, keccak256("link"), "Ether", "ETH", 18);
    }

    // ───────── wrap ─────────

    function test_wrapEthAndErc20EscrowTheValue() public {
        bytes32 ethId = _scoped(address(pool), address(0));
        vm.deal(USER, 5 ether);
        vm.prank(USER);
        pool.wrap{value: 1 ether}(ethId, 1 ether, keccak256("c0"));
        assertEq(address(pool).balance, 1 ether);

        bytes32 tId = pool.registerWrappedAuto(address(token), bytes32(0));
        vm.prank(USER);
        pool.wrap(tId, 3 ether, keccak256("c1"));
        assertEq(token.balanceOf(address(pool)), 3 ether);
    }

    function test_wrapOfAnIdFromAnotherPoolReverts() public {
        ConfidentialPoolS other = _deploy();
        bytes32 foreign = _scoped(address(other), address(0));
        vm.deal(USER, 1 ether);
        vm.prank(USER);
        vm.expectRevert(ConfidentialPoolS.NotRegistered.selector);
        pool.wrap{value: 1 ether}(foreign, 1 ether, keccak256("c"));
    }

    function test_wrapWithTheWrongEthValueReverts() public {
        bytes32 ethId = _scoped(address(pool), address(0));
        vm.deal(USER, 1 ether);
        vm.prank(USER);
        vm.expectRevert(ConfidentialPoolS.EthValueMismatch.selector);
        pool.wrap{value: 0.5 ether}(ethId, 1 ether, keccak256("c"));
    }

    // ───────── cross-out ─────────

    function _pv() internal view returns (ConfidentialPoolS.PublicValues memory pv) {
        pv.version = 1;
        pv.chainBinding = keccak256(abi.encodePacked(block.chainid, address(pool)));
        pv.spendRoot = bytes32(0);
    }

    function _settle(ConfidentialPoolS.PublicValues memory pv) internal {
        uint256 n = pv.leaves.length + pv.lockLeaves.length;
        bytes[] memory p = new bytes[](n);
        bytes32 mr;
        for (uint256 i; i < n; ++i) mr = keccak256(abi.encodePacked(mr, keccak256(p[i])));
        pv.memoRoot = mr;
        pool.settle(abi.encode(pv), "", p);
    }

    function _seedLeaves(uint256 n) internal {
        ConfidentialPoolS.PublicValues memory seed = _pv();
        seed.leaves = new bytes32[](n);
        for (uint256 i; i < n; ++i) seed.leaves[i] = keccak256(abi.encodePacked("seed-leaf", i));
        _settle(seed);
    }

    function _crossOutPv(bytes32 assetId, bytes32 nu, bytes32 destC)
        internal
        view
        returns (ConfidentialPoolS.PublicValues memory pv)
    {
        pv = _pv();
        pv.nullifiers = new bytes32[](1);
        pv.nullifiers[0] = nu;
        pv.crossOuts = new ConfidentialPoolS.CrossOut[](1);
        pv.crossOuts[0] = ConfidentialPoolS.CrossOut(
            1, destC, nu, assetId, keccak256(abi.encodePacked(uint16(1), destC, nu, assetId))
        );
    }

    function test_crossOutOfARegisteredAssetIsRecorded() public {
        _seedLeaves(1);
        bytes32 ethId = _scoped(address(pool), address(0));
        bytes32 nu = keccak256("nu-ok");
        bytes32 destC = keccak256("dest-ok");
        _settle(_crossOutPv(ethId, nu, destC));
        bytes32 claimId = keccak256(abi.encodePacked(uint16(1), destC, nu, ethId));
        assertEq(vm.load(address(pool), keccak256(abi.encode(claimId, uint256(77)))), destC, "recorded at slot 77");
    }

    function test_crossOutOfAnUnregisteredAssetReverts() public {
        _seedLeaves(1);
        ConfidentialPoolS other = _deploy();
        bytes32 foreign = _scoped(address(other), address(0));
        vm.expectRevert(ConfidentialPoolS.NotRegistered.selector);
        _settle(_crossOutPv(foreign, keccak256("nu-bad"), keccak256("dest-bad")));
    }

    function test_crossOutOfV1SharedTethIdReverts() public {
        _seedLeaves(1);
        bytes32 shared = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;
        vm.expectRevert(ConfidentialPoolS.NotRegistered.selector);
        _settle(_crossOutPv(shared, keccak256("nu-v1"), keccak256("dest-v1")));
    }

    // ───────── independence ─────────

    function test_sHasNoPredecessorOrRetirementSurface() public view {
        // the lineage surface is gone from the ABI: probe by selector, each call must fail to dispatch
        bytes4[5] memory gone = [
            bytes4(keccak256("PREDECESSOR()")),
            bytes4(keccak256("LINEAGE_STEWARD()")),
            bytes4(keccak256("CANONICAL_FACTORY()")),
            bytes4(keccak256("successor()")),
            bytes4(keccak256("createNextGen(address)"))
        ];
        for (uint256 i; i < gone.length; ++i) {
            (bool ok,) = address(pool).staticcall(abi.encodeWithSelector(gone[i]));
            assertFalse(ok, "lineage selector still dispatches");
        }
    }

    /// The reflection guests read these storage slots by index; S keeps v1's layout for them. Slot 77 (crossOutCommitment)
    /// and 81 (knownReflectionDigest) are proven by the cross-out and genesis tests above; 70 is the nullifier mapping.
    function test_nullifierSlotIsPinned() public {
        _seedLeaves(1);
        bytes32 ethId = _scoped(address(pool), address(0));
        bytes32 nu = keccak256("nu-slot");
        _settle(_crossOutPv(ethId, nu, keccak256("dest-slot")));
        assertTrue(vm.load(address(pool), keccak256(abi.encode(nu, uint256(70)))) != bytes32(0), "nullifierSpent at slot 70");
    }

    // ───────── no field assumption on ids ─────────

    /// BLS12-381's scalar modulus. S treats an asset id as 32 opaque bytes (a mapping key and hash input); nothing reduces it into a
    /// field, so ids at or above R (about 55% of them) must register, wrap and cross out exactly like the rest.
    uint256 constant BLS_R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;

    function test_idsAboveTheBlsScalarFieldWorkEndToEnd() public {
        SMockToken t;
        bytes32 id;
        for (uint256 i; i < 16; ++i) {
            t = new SMockToken(18);
            id = _scoped(address(pool), address(t));
            if (uint256(id) >= BLS_R) break;
        }
        require(uint256(id) >= BLS_R, "no id above R in 16 tries");
        assertEq(pool.registerWrappedAuto(address(t), bytes32(0)), id, "registered under the raw id");
        t.mint(USER, 5 ether);
        vm.startPrank(USER);
        t.approve(address(pool), type(uint256).max);
        pool.wrap(id, 1 ether, keccak256("c-high"));
        vm.stopPrank();
        assertEq(t.balanceOf(address(pool)), 1 ether);

        _seedLeaves(1);
        bytes32 nu = keccak256("nu-high");
        bytes32 destC = keccak256("dest-high");
        _settle(_crossOutPv(id, nu, destC));
        bytes32 claimId = keccak256(abi.encodePacked(uint16(1), destC, nu, id));
        assertEq(vm.load(address(pool), keccak256(abi.encode(claimId, uint256(77)))), destC, "cross-out of an id above R recorded");
    }

    function test_runtimeFitsEip170() public view {
        assertLt(address(pool).code.length, 24_576);
    }
}
