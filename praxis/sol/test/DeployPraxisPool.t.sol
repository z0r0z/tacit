// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {PraxisLocks, ISignetRelay} from "../src/PraxisLocks.sol";
import {PraxisPool} from "../src/PraxisPool.sol";
import {DeployPraxisPool} from "../script/DeployPraxisPool.s.sol";
import {StandInFactory, AnyBlock} from "./PraxisPool.t.sol";

interface TVm {
    function chainId(uint256) external;
    function etch(address, bytes calldata) external;
    function warp(uint256) external;
    function expectRevert(bytes calldata) external;
    function getNonce(address) external view returns (uint64);
    function computeCreateAddress(address, uint256) external pure returns (address);
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
}

/// the script with its pins and environment stood in by fields, so a test supplies its own without the shared process environment
contract Harness is DeployPraxisPool {
    address who;
    address factoryAt;
    address relayAt;
    address lockedAt;
    address poolAt;
    uint256 vkey;
    uint64[9] ws;
    address[] ms;
    mapping(string => uint256) nums;
    mapping(string => uint256) says;
    mapping(string => bool) saidSet;
    address[] saidMakers;

    function setDeployer(address a) external { who = a; }
    function setFactory(address a) external { factoryAt = a; }
    function setRelay(address a) external { relayAt = a; }
    function setLocks(address a) external { lockedAt = a; }
    function setPool(address a) external { poolAt = a; }
    function setVkey(uint256 v) external { vkey = v; }
    function setWords(uint64[9] memory w) external { ws = w; }
    function setMakers(address[] memory m) external { ms = m; }
    function setPin(string memory k, uint256 v) external { nums[k] = v; }
    function say(string memory k, uint256 v) external { says[k] = v; saidSet[k] = true; }
    function sayMakers(address[] memory m) external { saidMakers = m; }

    function deployer() public view override returns (address) { return who; }
    function gateVkeyPin() public view override returns (uint256) { return vkey; }
    function wordsPin() public view override returns (uint64[9] memory) { return ws; }
    function makersPin() public view override returns (address[] memory) { return ms; }
    function pin(string memory n) public view override returns (uint256) { return nums[n]; }

    function envAddr(string memory name, address dflt) public view override returns (address) {
        bytes32 h = keccak256(bytes(name));
        if (h == keccak256("PRAXIS_LOCKS") && lockedAt != address(0)) return lockedAt;
        if (h == keccak256("PRAXIS_POOL") && poolAt != address(0)) return poolAt;
        if (h == keccak256("PRAXIS_FACTORY")) return factoryAt != address(0) ? factoryAt : dflt;
        if (h == keccak256("PRAXIS_HEADER_RELAY")) return relayAt != address(0) ? relayAt : dflt;
        return dflt;
    }

    function envNum(string memory name, uint256 dflt) public view override returns (uint256) {
        bytes32 h = keccak256(bytes(name));
        string[7] memory names = ["SIZE", "LIST_CLOSE", "HORIZON", "PER_DAY", "CONFIRMATIONS", "DELAY", "GATE_VKEY"];
        for (uint256 i; i < names.length; ++i) {
            if (h == keccak256(bytes(string.concat("PRAXIS_", names[i]))) && saidSet[names[i]]) return says[names[i]];
        }
        return dflt;
    }

    function envAddrs(string memory name, address[] memory dflt) public view override returns (address[] memory) {
        if (keccak256(bytes(name)) == keccak256("PRAXIS_MAKERS") && saidMakers.length != 0) return saidMakers;
        return dflt;
    }

    function envNums(string memory, uint256[] memory dflt) public pure override returns (uint256[] memory) { return dflt; }
}

contract DeployPraxisPoolTest {
    TVm constant vm = TVm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    address constant DEPLOYER = address(0xD00D);
    address constant MAINNET_FACTORY = 0x0000000042c2D57499Df64BAF81bfA2C6E100535;
    address constant MAINNET_RELAY = 0x20A6ddc2C6E620c6248B5A34E85996516FDd19D0;
    uint256 constant LIST_CLOSE = 1_861_920_000;
    uint256 constant HORIZON = 1_893_456_000;
    uint256 constant GATE = 0x00aa5d8bcd46ce0ea2d0a1b3ba1c4b1e16d6a3f2e3c7d0c2d0b1a3e1f2c3d4e5;

    Harness h;
    StandInFactory factory;
    AnyBlock relay;

    function setUp() public {
        h = new Harness();
        factory = new StandInFactory();
        relay = new AnyBlock();
        h.setDeployer(DEPLOYER);
        h.setFactory(address(factory));
        h.setRelay(address(relay));
        h.setVkey(GATE);
        h.setWords([uint64(100), 128, 8, 8, 3, 1, 1, 64, 64]);
        h.setMakers(makers(3));
        h.setPin("SIZE", 10_000);
        h.setPin("LIST_CLOSE", LIST_CLOSE);
        h.setPin("HORIZON", HORIZON);
        h.setPin("PER_DAY", 2);
        h.setPin("CONFIRMATIONS", 6);
        h.setPin("DELAY", 36);
    }

    /// the pool's token etched first by somebody else: the same token, whoever sends it
    function frontRunEtch(address pool) internal {
        factory.etchCanonical(pool, bytes32(0), pool, "txBTC2", 18, bytes32(0));
    }

    function makers(uint256 n) internal pure returns (address[] memory m) {
        m = new address[](n);
        for (uint256 i; i < n; ++i) m[i] = address(uint160(0xa0 + i));
    }

    function expectFail(string memory why) internal {
        vm.expectRevert(abi.encodeWithSignature("Error(string)", why));
    }

    // ---- a test chain (31337): lands, and reads back as asked

    function test_a_fresh_run_lands_the_locks_the_token_and_the_pool_where_it_said() public {
        (address locks, address pool,) = h.run();
        PraxisPool p = PraxisPool(pool);
        require(address(p.locks()) == locks, "locks");
        require(PraxisLocks(locks).RESERVER() == pool, "reserver");
        require(p.size() == 10_000 && p.gateVkey() == GATE && p.perDay() == 2, "values");
        require(p.makerCount() == 3, "makers");
        require(PraxisLocks(locks).CONFIRMATIONS() == 6 && PraxisLocks(locks).DELAY() == 36, "depth");
        (bool ok, bytes memory out) = address(p.token()).staticcall(abi.encodeWithSignature("MINTER()"));
        require(ok && abi.decode(out, (address)) == pool, "the token's only minter is the pool");
        require(vm.getNonce(DEPLOYER) == 3, "locks, etch, pool: three transactions");
    }

    // ---- the pins: on a chain that is not a test chain a zero pin refuses, and the environment may only repeat a pin

    function onMainnet() internal {
        vm.chainId(1);
        vm.etch(MAINNET_FACTORY, address(factory).code);
        vm.etch(MAINNET_RELAY, address(relay).code);
        h.setFactory(address(0));
        h.setRelay(address(0));
        vm.warp(1_700_000_000);
        h.setPin("DELAY", 300);
    }

    function test_a_zero_pin_refuses_off_the_test_chains() public {
        onMainnet();
        h.setPin("DELAY", 0);
        expectFail("no value is pinned in this script yet for PRAXIS_DELAY");
        h.wiring();
    }

    function test_the_gate_vkey_pin_is_required_off_the_test_chains() public {
        onMainnet();
        h.setVkey(0);
        expectFail("no value is pinned in this script yet for the gate vkey");
        h.wiring();
    }

    function test_the_words_are_required() public {
        h.setWords([uint64(0), 0, 0, 0, 0, 0, 0, 0, 0]);
        expectFail("the encoder words are not set (they come with the wrap key)");
        h.wiring();
    }

    /// every one of the nine, not the first two only
    function test_every_word_is_required() public {
        for (uint256 i; i < 9; ++i) {
            uint64[9] memory w = [uint64(100), 128, 8, 8, 3, 1, 1, 64, 64];
            w[i] = 0;
            h.setWords(w);
            vm.expectRevert(abi.encodeWithSignature("Error(string)", "the encoder words are not set (they come with the wrap key)"));
            h.wiring();
        }
    }

    function test_an_empty_maker_set_refuses() public {
        h.setMakers(new address[](0));
        expectFail("the maker set must be 2 to 16 addresses");
        h.wiring();
    }

    /// one maker would hold the lock's whole key
    function test_one_maker_refuses() public {
        h.setMakers(makers(1));
        expectFail("the maker set must be 2 to 16 addresses");
        h.wiring();
    }

    function test_seventeen_makers_refuse() public {
        h.setMakers(makers(17));
        expectFail("the maker set must be 2 to 16 addresses");
        h.wiring();
    }

    function test_a_zero_daily_cap_refuses_on_every_chain() public {
        h.setPin("PER_DAY", 0);
        expectFail("PRAXIS_PER_DAY is zero");
        h.wiring();
    }

    function test_a_gate_vkey_outside_the_field_refuses() public {
        h.setVkey(0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001);
        expectFail("the gate vkey is not a field element");
        h.wiring();
    }

    function test_a_maker_named_twice_refuses() public {
        address[] memory m = makers(3);
        m[2] = m[0];
        h.setMakers(m);
        expectFail("a maker is named twice");
        h.wiring();
    }

    function test_an_environment_value_may_only_repeat_the_pin_off_the_test_chains() public {
        onMainnet();
        h.say("SIZE", 20_000);
        expectFail("PRAXIS_SIZE is not the pin in the script");
        h.wiring();
    }

    function test_an_environment_value_overrides_the_pin_on_a_test_chain() public {
        h.say("SIZE", 20_000);
        require(h.wiring().size == 20_000, "size");
    }

    function test_the_mainnet_run_with_every_pin_set_lands() public {
        onMainnet();
        // the factory and relay pins are the deployments' addresses, with stand-in code for this test
        (, address pool,) = h.run();
        require(PraxisPool(pool).size() == 10_000, "size");
        require(PraxisLocks(address(PraxisPool(pool).locks())).CONFIRMATIONS() == 6, "confirmations");
    }

    function test_mainnet_locks_refuse_fewer_than_six_confirmations() public {
        onMainnet();
        h.setPin("CONFIRMATIONS", 3);
        vm.expectRevert(abi.encodeWithSelector(PraxisLocks.Shallow.selector));
        h.run();
    }

    function test_mainnet_locks_refuse_a_delay_under_300_blocks() public {
        onMainnet();
        h.setPin("DELAY", 299);
        vm.expectRevert(abi.encodeWithSelector(PraxisLocks.Shallow.selector));
        h.run();
    }

    // ---- a token etched first by somebody else is the same token: the run takes it up

    function test_a_token_etched_ahead_is_taken_up() public {
        address pool = h.createAddress(DEPLOYER, 2); // locks at 0, the etch's place at 1, the pool at 2
        frontRunEtch(pool);
        (address locks, address landed,) = h.run();
        require(landed == pool, "the pool is where its token is");
        require(PraxisLocks(locks).RESERVER() == pool, "reserver");
        (bool ok, bytes memory out) = address(PraxisPool(pool).token()).staticcall(abi.encodeWithSignature("MINTER()"));
        require(ok && abi.decode(out, (address)) == pool, "the token's only minter is the pool");
        require(vm.getNonce(DEPLOYER) == 3, "locks, a transfer to keep the place, pool");
    }

    function test_a_run_that_stopped_is_taken_up_after_the_token_was_etched_ahead() public {
        address pool = h.createAddress(DEPLOYER, 2);
        vm.startPrank(DEPLOYER);
        address locks = address(new PraxisLocks(ISignetRelay(address(relay)), 6, 36, pool));
        vm.stopPrank();
        // the run stopped after the locks; the etch's place (nonce 1) is empty and somebody etched the token
        frontRunEtch(pool);
        h.setLocks(locks);
        (, address landed,) = h.run();
        require(landed == pool && vm.getNonce(DEPLOYER) == 3, "the pool still lands at its predicted address");
    }

    /// somebody etches the token of the address at the deployer's next nonce, which the run would read as its own etch
    /// having landed: the pool is read from the locks instead, so the run still lands where the locks reserve
    function test_a_token_etched_for_the_next_nonce_does_not_move_the_pool() public {
        address pool = h.createAddress(DEPLOYER, 2);
        vm.startPrank(DEPLOYER);
        address locks = address(new PraxisLocks(ISignetRelay(address(relay)), 6, 36, pool));
        vm.stopPrank();
        // the deployer's nonce is 1: the etch is still to be sent, and the token of the address at nonce 1 is etched ahead
        frontRunEtch(h.createAddress(DEPLOYER, 1));
        h.setLocks(locks);
        Harness.Plan memory p = h.plan(h.wiring());
        require(p.pool == pool && p.etch, "the pool is where the locks reserve, and its etch is still to send");
        (, address landed,) = h.run();
        require(landed == pool && vm.getNonce(DEPLOYER) == 3, "the pool lands at the locks' reserver");
    }

    function test_the_horizon_must_clear_the_grace_and_the_margin() public {
        h.setPin("HORIZON", LIST_CLOSE + 66 days);
        expectFail("the horizon is too close to the list close");
        h.wiring();
    }

    function test_a_list_close_in_the_past_refuses() public {
        vm.warp(LIST_CLOSE + 1);
        expectFail("the list close is not in the future");
        h.wiring();
    }

    // ---- a landed pool is checked, not sent again

    function test_a_landed_pool_is_checked_against_the_wiring() public {
        (, address pool,) = h.run();
        h.setPool(pool);
        h.run();
        h.say("SIZE", 20_000);
        expectFail("pool size");
        h.run();
    }

    // ---- a run that stopped is taken up: the locks landed, then the etch, then the pool

    function test_a_run_that_stopped_after_the_locks_is_taken_up() public {
        Harness.Wiring memory w = h.wiring();
        address pool = h.createAddress(DEPLOYER, 2); // locks at 0, etch at 1, pool at 2
        vm.startPrank(DEPLOYER);
        address locks = address(new PraxisLocks(ISignetRelay(address(relay)), 6, 36, pool));
        vm.stopPrank();
        require(w.deployer == DEPLOYER, "deployer");
        h.setLocks(locks);
        (address l2, address p2,) = h.run();
        require(l2 == locks && p2 == pool, "taken up at the predicted pool");
        require(vm.getNonce(DEPLOYER) == 3, "three transactions in all");
    }

    function test_locks_that_reserve_for_another_pool_refuse() public {
        vm.startPrank(DEPLOYER);
        address locks = address(new PraxisLocks(ISignetRelay(address(relay)), 6, 36, address(0xBAD)));
        vm.stopPrank();
        h.setLocks(locks);
        expectFail("PRAXIS_LOCKS does not reserve for the pool this nonce predicts");
        h.run();
    }

    function test_the_create_address_matches_the_vm() public view {
        uint256[9] memory ns = [uint256(0), 1, 2, 127, 128, 255, 256, 65535, 65536];
        for (uint256 i; i < ns.length; ++i) {
            require(h.createAddress(DEPLOYER, ns[i]) == vm.computeCreateAddress(DEPLOYER, ns[i]), "rlp");
        }
        require(h.createAddress(DEPLOYER, 16_777_216) == vm.computeCreateAddress(DEPLOYER, 16_777_216), "rlp 2^24");
    }
}
