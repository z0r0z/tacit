// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {PraxisLocks, ISignetRelay} from "../src/PraxisLocks.sol";
import {PraxisPool, ICanonicalAssetFactory} from "../src/PraxisPool.sol";

interface Vm {
    function startBroadcast(address) external;
    function stopBroadcast() external;
    function getNonce(address) external view returns (uint64);
    function envOr(string calldata, address) external view returns (address);
    function envOr(string calldata, uint256) external view returns (uint256);
    function envOr(string calldata, bytes32) external view returns (bytes32);
    function envAddress(string calldata) external view returns (address);
    function envOr(string calldata, string calldata, address[] calldata) external view returns (address[] memory);
    function envOr(string calldata, string calldata, uint256[] calldata) external view returns (uint256[] memory);
    function getDeployedCode(string calldata) external view returns (bytes memory);
    function readFile(string calldata) external view returns (string memory);
    function projectRoot() external view returns (string memory);
    function keyExistsJson(string calldata, string calldata) external view returns (bool);
    function parseJsonKeys(string calldata, string calldata) external view returns (string[] memory);
    function parseJson(string calldata, string calldata) external view returns (bytes memory);
}

interface IToken {
    function MINTER() external view returns (address);
    function decimals() external view returns (uint8);
}

/// @notice Deploys the txBTC pool: a PraxisLocks that only the pool reserves on, the pool's token (etched by the canonical factory in a
///         transaction of its own, as a pool and its token do not fit one transaction under a per-transaction gas cap), then the
///         PraxisPool. It has no owner, no setters and no upgrade path, so everything is fixed here, and nothing about the deploy can be
///         changed afterwards.
///
///         The pool and its locks name each other (the locks' RESERVER is the pool; the pool reads it in its constructor), so the pool's
///         address is predicted from the deployer's nonce: locks at nonce n, the token's etch at n+1, the pool at n+2. The run refuses
///         unless the pool lands exactly there, because the token's id and address are derived from the pool's. The token's address does
///         not depend on who etches it, so one etched first by someone else is taken up: the etch's nonce then goes to a transfer of
///         nothing to the deployer itself, and the pool still lands at n+2.
///
///         What it is wired to, and where each value comes from:
///           factory       FACTORY_PIN (the v1 CanonicalAssetFactory; contracts/deployments/1.json). It must have code on the chain.
///           header relay  HEADER_RELAY_PIN (the Bitcoin header relay; contracts/deployments/1.json headerRelay). It must have code.
///           gate vkey     PINNED (GATE_VKEY_PIN): the SP1 program key of the gate program. ZERO until that program is built for SP1.
///           words         PINNED (WORDS_PIN): the encoder's nine header words, in `file::write_header` order. ZERO until the BLS12-381
///                         wrap key exists, because `unknowns` and `jr` come from the size of that Groth16 system.
///           makers        PINNED (MAKERS_PIN): the fixed maker set, 2 to 16 distinct addresses. EMPTY until chosen.
///           size, dates   PINNED (SIZE_PIN, LIST_CLOSE_PIN, HORIZON_PIN, PER_DAY_PIN) and the locks' depth (CONFIRMATIONS_PIN, DELAY_PIN).
///                         ZERO until chosen. PraxisLocks itself refuses fewer than 6 confirmations or a delay under 300 blocks on chain id 1.
///
///         On any chain but the test chains below, a zero pin makes the run refuse, and a PRAXIS_* environment variable may only repeat
///         a pin. A TEST CHAIN (Sepolia, Holesky, Hoodi, anvil) takes every value from the environment instead (PRAXIS_FACTORY,
///         PRAXIS_HEADER_RELAY, PRAXIS_GATE_VKEY, PRAXIS_WORDS and PRAXIS_MAKERS comma-separated, PRAXIS_SIZE, PRAXIS_LIST_CLOSE,
///         PRAXIS_HORIZON, PRAXIS_PER_DAY, PRAXIS_CONFIRMATIONS, PRAXIS_DELAY) with the pins as defaults, so a signet-backed run does not
///         edit this file. Nothing about a test deploy is a claim about a mainnet one.
///
///         A dry run needs no key:
///           PRAXIS_DEPLOYER=0x... forge script script/DeployPraxisPool.s.sol --fork-url $SEPOLIA_RPC   (values as above)
///         The deploy adds --broadcast and the deployer's key (--private-key, or --account for a keystore).
///
///         A run that stopped after the locks (or after the etch) is taken up by naming the landed locks in PRAXIS_LOCKS: the pool is then
///         predicted from the deployer's current nonce, and the locks are held to the same wiring. A rerun after everything landed finds
///         the pool at its predicted address only if the nonce it is asked for is the original; use PRAXIS_POOL to name a landed pool and
///         the run only checks it.
contract DeployPraxisPool {
    Vm internal constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    /// The v1 canonical ERC-20 factory (contracts/deployments/1.json). Checked for code at run time.
    address internal constant FACTORY_PIN = 0x0000000042c2D57499Df64BAF81bfA2C6E100535;
    /// The Bitcoin header relay (contracts/deployments/1.json headerRelay). Checked for code at run time.
    address internal constant HEADER_RELAY_PIN = 0x20A6ddc2C6E620c6248B5A34E85996516FDd19D0;
    /// The gate program's SP1 key. Zero until the program is built for SP1.
    uint256 internal constant GATE_VKEY_PIN = 0;
    uint256 internal constant SIZE_PIN = 0;
    uint256 internal constant LIST_CLOSE_PIN = 0;
    uint256 internal constant HORIZON_PIN = 0;
    uint256 internal constant PER_DAY_PIN = 0;
    uint256 internal constant CONFIRMATIONS_PIN = 0;
    uint256 internal constant DELAY_PIN = 0;

    uint256 internal constant MAX_MAKERS = 16;
    /// BLS12-381's scalar field: the gate vkey is a public input, an element of it (PraxisPool refuses one that is not)
    uint256 internal constant FR = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;
    string internal constant SYMBOL = "txBTC2";

    /// The nine header words (`file::write_header` order: unknowns, n, k1, k2, jq, jr, k, d_r, g). All zero until the wrap key exists.
    function wordsPin() public view virtual returns (uint64[9] memory w) {}

    /// The fixed maker set. Empty until chosen.
    function makersPin() public view virtual returns (address[] memory m) {}

    function gateVkeyPin() public view virtual returns (uint256) {
        return GATE_VKEY_PIN;
    }

    function pin(string memory name) public view virtual returns (uint256) {
        bytes32 n = keccak256(bytes(name));
        if (n == keccak256("SIZE")) return SIZE_PIN;
        if (n == keccak256("LIST_CLOSE")) return LIST_CLOSE_PIN;
        if (n == keccak256("HORIZON")) return HORIZON_PIN;
        if (n == keccak256("PER_DAY")) return PER_DAY_PIN;
        if (n == keccak256("CONFIRMATIONS")) return CONFIRMATIONS_PIN;
        if (n == keccak256("DELAY")) return DELAY_PIN;
        revert("unknown pin");
    }

    /// Where the optional variables are read from (virtual so a test supplies its own without touching the process environment).
    function envAddr(string memory name, address dflt) public view virtual returns (address) {
        return vm.envOr(name, dflt);
    }

    function envNum(string memory name, uint256 dflt) public view virtual returns (uint256) {
        return vm.envOr(name, dflt);
    }

    function envAddrs(string memory name, address[] memory dflt) public view virtual returns (address[] memory) {
        return vm.envOr(name, ",", dflt);
    }

    function envNums(string memory name, uint256[] memory dflt) public view virtual returns (uint256[] memory) {
        return vm.envOr(name, ",", dflt);
    }

    function deployer() public view virtual returns (address) {
        return vm.envAddress("PRAXIS_DEPLOYER");
    }

    function isTestChain(uint256 id) public pure returns (bool) {
        return id == 11155111 || id == 17000 || id == 560048 || id == 31337;
    }

    struct Wiring {
        address deployer;
        ICanonicalAssetFactory factory;
        ISignetRelay relay;
        uint256 confirmations;
        uint256 delay;
        uint64 size;
        uint256 gateVkey;
        uint64[9] words;
        address[] makers;
        uint256 listClose;
        uint256 horizon;
        uint256 perDay;
    }

    struct Plan {
        address locks;
        bool deployLocks;
        address pool;
        bool etch;
    }

    // ---- the value of one setting: pinned, or (on a test chain) from the environment with the pin as default

    function _num(string memory name, string memory envName) internal view returns (uint256 v) {
        uint256 p = pin(name);
        if (isTestChain(block.chainid)) {
            v = envNum(envName, p);
        } else {
            require(p != 0, string.concat("no value is pinned in this script yet for ", envName));
            v = envNum(envName, p);
            require(v == p, string.concat(envName, " is not the pin in the script"));
        }
    }

    function _addr(string memory envName, address p) internal view returns (address v) {
        if (isTestChain(block.chainid)) return envAddr(envName, p);
        require(p != address(0), string.concat("no value is pinned in this script yet for ", envName));
        v = envAddr(envName, p);
        require(v == p, string.concat(envName, " is not the pin in the script"));
    }

    /// The wiring this run is told to build, with every refusal that does not need the deployer's nonce.
    function wiring() public view returns (Wiring memory w) {
        w.deployer = deployer();
        require(w.deployer != address(0), "PRAXIS_DEPLOYER is not set");
        w.factory = ICanonicalAssetFactory(_addr("PRAXIS_FACTORY", FACTORY_PIN));
        w.relay = ISignetRelay(_addr("PRAXIS_HEADER_RELAY", HEADER_RELAY_PIN));
        require(address(w.factory).code.length != 0, "there is no factory at the factory address on this chain");
        require(address(w.relay).code.length != 0, "there is no header relay at the relay address on this chain");

        w.confirmations = _num("CONFIRMATIONS", "PRAXIS_CONFIRMATIONS");
        w.delay = _num("DELAY", "PRAXIS_DELAY");
        require(w.confirmations != 0, "PRAXIS_CONFIRMATIONS must be at least 1");
        uint256 size = _num("SIZE", "PRAXIS_SIZE");
        require(size != 0 && size <= type(uint64).max, "PRAXIS_SIZE is zero or does not fit u64");
        w.size = uint64(size);
        w.listClose = _num("LIST_CLOSE", "PRAXIS_LIST_CLOSE");
        w.horizon = _num("HORIZON", "PRAXIS_HORIZON");
        w.perDay = _num("PER_DAY", "PRAXIS_PER_DAY");
        require(w.perDay != 0, "PRAXIS_PER_DAY is zero");
        require(w.listClose > block.timestamp, "the list close is not in the future");
        // the pool's own rule (a lock's claim grace, the least redeem window and the redeem margin must fit before the horizon), refused here before any gas is spent
        require(w.listClose + 7 days + 30 days + 30 days <= w.horizon, "the horizon is too close to the list close");

        // the gate key
        uint256 vkey = gateVkeyPin();
        if (isTestChain(block.chainid)) {
            w.gateVkey = envNum("PRAXIS_GATE_VKEY", vkey);
        } else {
            require(vkey != 0, "no value is pinned in this script yet for the gate vkey");
            w.gateVkey = envNum("PRAXIS_GATE_VKEY", vkey);
            require(w.gateVkey == vkey, "PRAXIS_GATE_VKEY is not the pin in the script");
        }
        require(w.gateVkey != 0, "the gate vkey is zero");
        require(w.gateVkey < FR, "the gate vkey is not a field element");

        // the nine words
        uint64[9] memory pinned = wordsPin();
        uint256[] memory said = envNums("PRAXIS_WORDS", new uint256[](0));
        if (isTestChain(block.chainid) && said.length != 0) {
            require(said.length == 9, "PRAXIS_WORDS is nine numbers");
            for (uint256 i; i < 9; ++i) {
                require(said[i] <= type(uint64).max, "a word does not fit u64");
                w.words[i] = uint64(said[i]);
            }
        } else {
            w.words = pinned;
            if (said.length != 0) {
                require(said.length == 9, "PRAXIS_WORDS is nine numbers");
                for (uint256 i; i < 9; ++i) require(said[i] == pinned[i], "PRAXIS_WORDS is not the pin in the script");
            }
        }
        for (uint256 i; i < 9; ++i) {
            require(w.words[i] != 0, "the encoder words are not set (they come with the wrap key)");
        }

        // the makers
        address[] memory pm = makersPin();
        address[] memory sm = envAddrs("PRAXIS_MAKERS", new address[](0));
        if (isTestChain(block.chainid) && sm.length != 0) {
            w.makers = sm;
        } else {
            w.makers = pm;
            if (sm.length != 0) {
                require(sm.length == pm.length, "PRAXIS_MAKERS is not the pin in the script");
                for (uint256 i; i < sm.length; ++i) require(sm[i] == pm[i], "PRAXIS_MAKERS is not the pin in the script");
            }
        }
        require(w.makers.length >= 2 && w.makers.length <= MAX_MAKERS, "the maker set must be 2 to 16 addresses");
        for (uint256 i; i < w.makers.length; ++i) {
            require(w.makers[i] != address(0), "a maker is the zero address");
            for (uint256 j; j < i; ++j) require(w.makers[i] != w.makers[j], "a maker is named twice");
        }
    }

    /// Where the locks and the pool will be, given the deployer's nonce and whether a landed locks contract was named.
    function plan(Wiring memory w) public view returns (Plan memory p) {
        uint64 n = vm.getNonce(w.deployer);
        p.locks = envAddr("PRAXIS_LOCKS", address(0));
        if (p.locks == address(0)) {
            // locks at n, the etch at n+1, the pool at n+2
            p.deployLocks = true;
            p.locks = createAddress(w.deployer, n);
            p.pool = createAddress(w.deployer, uint256(n) + 2);
            // the token's address follows from the pool's alone, so anyone may etch it first: the same token, which the pool
            // takes up. It is etched here only if it is not there yet
            p.etch = _tokenOf(w, p.pool) == address(0);
        } else {
            require(p.locks.code.length != 0, "PRAXIS_LOCKS has no code on this chain");
            // The pool is the account the locks reserve for: read it there. The nonce alone cannot say where the pool will be,
            // because anyone may etch the token of any address, and a token already there for the address at nonce n would
            // read as an etch that landed. The pool is at n if our etch landed and at n + 1 if it is still to be sent.
            address reserver = PraxisLocks(p.locks).RESERVER();
            require(
                reserver == createAddress(w.deployer, n) || reserver == createAddress(w.deployer, uint256(n) + 1),
                "PRAXIS_LOCKS does not reserve for the pool this nonce predicts"
            );
            p.pool = reserver;
            p.etch = _tokenOf(w, p.pool) == address(0);
        }
    }

    function _tokenOf(Wiring memory w, address pool) internal view returns (address) {
        bytes32 id = w.factory.deriveAssetId(pool, bytes32(0), SYMBOL, 18, bytes32(0));
        return w.factory.tokenOf(id, pool, SYMBOL, 18, bytes32(0));
    }

    function run() external returns (address locks, address pool, Wiring memory w) {
        w = wiring();
        address existing = envAddr("PRAXIS_POOL", address(0));
        if (existing != address(0)) {
            // only check a pool that already landed; nothing is sent
            require(existing.code.length != 0, "PRAXIS_POOL has no code on this chain");
            pool = existing;
            locks = address(PraxisPool(pool).locks());
            _check(pool, locks, w);
            _print(pool, locks, w);
            return (locks, pool, w);
        }
        Plan memory p = plan(w);
        locks = p.locks;
        pool = p.pool;
        vm.startBroadcast(w.deployer);
        if (p.deployLocks) {
            address made = address(new PraxisLocks(w.relay, w.confirmations, w.delay, pool));
            require(made == locks, "the locks landed at an address other than predicted");
        }
        if (p.etch) {
            (, address t) = w.factory.etchCanonical(pool, bytes32(0), pool, SYMBOL, 18, bytes32(0));
            require(t != address(0), "the factory made no token");
        } else if (createAddress(w.deployer, vm.getNonce(w.deployer)) != pool) {
            // somebody etched this pool's token first (it is the same token, whoever sends it): the etch's place in the
            // deployer's nonces is taken by a transfer of nothing to itself, so the pool still lands where its token is
            (bool sent,) = payable(w.deployer).call{value: 0}("");
            require(sent, "could not keep the pool's place in the deployer's nonces");
        }
        address landed = address(
            new PraxisPool(
                w.factory, PraxisLocks(locks), w.size, w.makers, w.gateVkey, w.words, w.listClose, w.horizon, w.perDay
            )
        );
        vm.stopBroadcast();
        require(landed == pool, "the pool landed at an address other than predicted: its token is not the etched one");
        _check(pool, locks, w);
        _print(pool, locks, w);
    }

    /// The landed pool and locks are this build's code, wired exactly as asked. Reverts on any difference.
    function _check(address pool, address locks, Wiring memory w) internal view {
        require(pool.code.length != 0 && locks.code.length != 0, "the pool or its locks are not on chain");
        require(sameCode(pool, "PraxisPool.sol", "PraxisPool"), "pool code is not this build's PraxisPool");
        require(sameCode(locks, "PraxisLocks.sol", "PraxisLocks"), "locks code is not this build's PraxisLocks");
        PraxisPool pp = PraxisPool(pool);
        PraxisLocks ll = PraxisLocks(locks);
        require(address(pp.locks()) == locks, "pool locks");
        require(ll.RESERVER() == pool, "locks RESERVER is not the pool");
        require(address(ll.relay()) == address(w.relay), "locks relay");
        require(ll.CONFIRMATIONS() == w.confirmations, "locks CONFIRMATIONS");
        require(ll.DELAY() == w.delay, "locks DELAY");
        require(pp.size() == w.size, "pool size");
        require(pp.gateVkey() == w.gateVkey, "pool gateVkey");
        require(pp.listClose() == w.listClose, "pool listClose");
        require(pp.redeemClose() == w.horizon - pp.REDEEM_MARGIN(), "pool redeemClose");
        require(pp.perDay() == w.perDay, "pool perDay");
        require(pp.makerCount() == w.makers.length, "pool maker count");
        for (uint256 i; i < w.makers.length; ++i) require(pp.makers(i) == w.makers[i], "pool makers");
        bytes memory prefix = "PXLOCK01";
        for (uint256 i; i < 9; ++i) prefix = abi.encodePacked(prefix, _le64(w.words[i]));
        require(keccak256(pp.headerPrefix()) == keccak256(prefix), "pool header words");
        address token = address(pp.token());
        require(token == _tokenOf(w, pool), "the pool's token is not the factory's token for it");
        require(IToken(token).MINTER() == pool, "the token's minter is not the pool");
        require(IToken(token).decimals() == 18, "the token's decimals");
    }

    function _le64(uint64 v) internal pure returns (bytes8 out) {
        bytes memory b = new bytes(8);
        for (uint256 i; i < 8; ++i) b[i] = bytes1(uint8(v >> (8 * i)));
        out = bytes8(b);
    }

    function createAddress(address from, uint256 nonce) public pure returns (address) {
        bytes memory rlp;
        if (nonce == 0) {
            rlp = abi.encodePacked(bytes1(0xd6), bytes1(0x94), from, bytes1(0x80));
        } else if (nonce <= 0x7f) {
            rlp = abi.encodePacked(bytes1(0xd6), bytes1(0x94), from, uint8(nonce));
        } else if (nonce <= 0xff) {
            rlp = abi.encodePacked(bytes1(0xd7), bytes1(0x94), from, bytes1(0x81), uint8(nonce));
        } else if (nonce <= 0xffff) {
            rlp = abi.encodePacked(bytes1(0xd8), bytes1(0x94), from, bytes1(0x82), uint16(nonce));
        } else if (nonce <= 0xffffff) {
            rlp = abi.encodePacked(bytes1(0xd9), bytes1(0x94), from, bytes1(0x83), uint24(nonce));
        } else {
            require(nonce <= type(uint32).max, "nonce too large");
            rlp = abi.encodePacked(bytes1(0xda), bytes1(0x94), from, bytes1(0x84), uint32(nonce));
        }
        return address(uint160(uint256(keccak256(rlp))));
    }

    struct ImmutableRef {
        uint256 length;
        uint256 start;
    }

    /// Whether the code at `at` is this build's contract `name` of source `file`, the bytes of its immutables left out of the comparison.
    function sameCode(address at, string memory file, string memory name) public view returns (bool) {
        bytes memory want = vm.getDeployedCode(string.concat(file, ":", name));
        bytes memory got = at.code;
        if (got.length != want.length) return false;
        string memory json = vm.readFile(string.concat(vm.projectRoot(), "/out/", file, "/", name, ".json"));
        string memory refs = ".deployedBytecode.immutableReferences";
        if (vm.keyExistsJson(json, refs)) {
            string[] memory ids = vm.parseJsonKeys(json, refs);
            for (uint256 i; i < ids.length; ++i) {
                ImmutableRef[] memory r = abi.decode(vm.parseJson(json, string.concat(refs, ".", ids[i])), (ImmutableRef[]));
                for (uint256 j; j < r.length; ++j) {
                    for (uint256 k; k < r[j].length; ++k) {
                        got[r[j].start + k] = 0;
                        want[r[j].start + k] = 0;
                    }
                }
            }
        }
        return keccak256(got) == keccak256(want);
    }

    // ---- console output (the console's address, as forge-std's console does)

    address internal constant CONSOLE = 0x000000000000000000636F6e736F6c652e6c6f67;

    function _log(string memory s, address a) internal view {
        (bool ok,) = CONSOLE.staticcall(abi.encodeWithSignature("log(string,address)", s, a));
        ok;
    }

    function _log(string memory s, uint256 a) internal view {
        (bool ok,) = CONSOLE.staticcall(abi.encodeWithSignature("log(string,uint256)", s, a));
        ok;
    }

    function _print(address pool, address locks, Wiring memory w) internal view {
        _log("chain", block.chainid);
        _log("deployer", w.deployer);
        _log("praxis locks", locks);
        _log("praxis pool", pool);
        _log("token (txBTC2)", address(PraxisPool(pool).token()));
        _log("factory", address(w.factory));
        _log("header relay", address(w.relay));
        _log("confirmations", w.confirmations);
        _log("delay", w.delay);
        _log("size (sats)", uint256(w.size));
        _log("makers", w.makers.length);
        _log("list close", w.listClose);
        _log("horizon", w.horizon);
        _log("per day", w.perDay);
        _log("gate vkey", w.gateVkey);
        _log("deployBlock (the block this ran against)", block.number);
    }
}
