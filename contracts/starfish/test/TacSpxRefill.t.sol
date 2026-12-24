// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacSpx} from "../src/TacSpxPool.sol";
import {TacSpxRefill} from "../src/TacSpxRefill.sol";

interface RefillVm {
    function chainId(uint256) external;
    function etch(address, bytes calldata) external;
    function deal(address, uint256) external;
    function store(address, bytes32, bytes32) external;
    function skip(bool) external;
    function envOr(string calldata, bool) external returns (bool);
}

contract RefillFixture {
    address constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function give(address to, uint256 n) external { balanceOf[to] += n; }
    function approve(address to, uint256 n) external returns (bool) { allowance[msg.sender][to] = n; return true; }
    function transferFrom(address from, address to, uint256 n) external returns (bool) {
        allowance[from][msg.sender] -= n;
        balanceOf[from] -= n;
        balanceOf[to] += n;
        return true;
    }
    function transfer(address to, uint256 n) external returns (bool) {
        balanceOf[msg.sender] -= n;
        balanceOf[to] += n;
        return true;
    }
    function burn(address to) external returns (uint256, uint256) {
        require(balanceOf[address(this)] == 1e18);
        balanceOf[address(this)] = 0;
        RefillFixture(TacSpx.TAC).give(to, 1000);
        RefillFixture(TacSpx.SPX).give(to, 1000);
        return (1000, 1000);
    }
    function getReserves() external pure returns (uint112, uint112, uint32) { return (1000000, 1000000, 0); }
    function swap(uint256 x, uint256 y, address to, bytes calldata) external {
        if (address(this) == TacSpx.LP) {
            require(x == 0 && y == 996 && RefillFixture(TacSpx.TAC).balanceOf(address(this)) == 1000);
            RefillFixture(TacSpx.SPX).give(to, y);
        } else {
            require(y == 0 && x == 1986 && RefillFixture(TacSpx.SPX).balanceOf(address(this)) == 1996);
            RefillFixture(WETH).give(to, x);
        }
    }
    function withdraw(uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok);
    }
}

contract TacSpxRefillTest {
    RefillVm constant vm = RefillVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    address constant MARKET = address(bytes20(hex"52c77b0cb827afbad022e6d6caf2c44452edbc39"));
    TacSpxRefill helper;
    receive() external payable {}

    function setUp() public {
        vm.chainId(1);
        helper = new TacSpxRefill();
        for (uint256 i; i < 5; i++) {
            address[5] memory tokens = [TacSpx.LP, TacSpx.TAC, TacSpx.SPX, WETH, MARKET];
            vm.etch(tokens[i], type(RefillFixture).runtimeCode);
        }
        vm.deal(WETH, 1 ether);
        RefillFixture(TacSpx.LP).give(address(this), 1e18);
        RefillFixture(TacSpx.LP).approve(address(helper), 1e18);
    }

    function testRefillPaysOnlyCaller() public {
        uint256 before = address(this).balance;
        require(helper.refill(1e18, 1986, block.timestamp) == 1986);
        require(address(this).balance == before + 1986 && address(helper).balance == 0);
    }

    function testRefillRollsBack() public {
        (bool ok,) = address(helper).call(abi.encodeCall(helper.refill, (1e18, 1987, block.timestamp)));
        require(!ok);
        (ok,) = address(helper).call(abi.encodeCall(helper.refill, (1e18, 1, block.timestamp - 1)));
        require(!ok && RefillFixture(TacSpx.LP).balanceOf(address(this)) == 1e18);
        require(RefillFixture(TacSpx.TAC).balanceOf(TacSpx.LP) == 0);
    }
}

/// Set TAC_SPX_FORK=true with forge --fork-url to exercise the deployed pair and WETH code.
/// Only this test wallet's LP balance is synthesized, on the in-memory fork.
contract TacSpxRefillForkTest {
    RefillVm constant vm = RefillVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    receive() external payable {}
    function testForkRoute() public {
        vm.skip(!vm.envOr("TAC_SPX_FORK", false));
        TacSpxRefill helper = new TacSpxRefill();
        uint256 amount = 1e9;
        vm.store(TacSpx.LP, keccak256(abi.encode(address(this), uint256(1))), bytes32(amount));
        require(RefillFixture(TacSpx.LP).balanceOf(address(this)) == amount);
        RefillFixture(TacSpx.LP).approve(address(helper), amount);
        uint256 before = address(this).balance;
        uint256 received = helper.refill(amount, 1, block.timestamp);
        require(received > 0 && address(this).balance == before + received);
    }
}
