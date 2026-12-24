// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacSpx, TacSpxPool, ITurns, ITacitV2Hasher} from "../src/TacSpxPool.sol";
import {TacSpxZap} from "../src/TacSpxZap.sol";

interface TacSpxVm {
    function chainId(uint256) external;
    function etch(address, bytes calldata) external;
}

contract TacSpxFixture {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function getPair(address a, address b) external pure returns (address) {
        require(a == TacSpx.TAC && b == TacSpx.SPX);
        return TacSpx.LP;
    }
    function give(address to, uint256 n) external { balanceOf[to] += n; }
    function approve(address spender, uint256 n) external returns (bool) {
        allowance[msg.sender][spender] = n;
        return true;
    }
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
    function getReserves() external pure returns (uint112, uint112, uint32) { return (200, 100, 0); }
    function totalSupply() external pure returns (uint256) { return 100e10; }
    function mint(address to) external returns (uint256) {
        require(TacSpxFixture(TacSpx.TAC).balanceOf(address(this)) == 20);
        require(TacSpxFixture(TacSpx.SPX).balanceOf(address(this)) == 10);
        balanceOf[to] += 10e10;
        return 10e10;
    }
}

contract TacSpxTest {
    TacSpxVm constant vm = TacSpxVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    TacSpxPool pool;
    TacSpxZap zap;
    TacSpxFixture constant lp = TacSpxFixture(TacSpx.LP);
    TacSpxFixture constant tac = TacSpxFixture(TacSpx.TAC);
    TacSpxFixture constant spx = TacSpxFixture(TacSpx.SPX);

    function setUp() public {
        vm.chainId(1);
        bytes memory code = type(TacSpxFixture).runtimeCode;
        vm.etch(TacSpx.FACTORY, code);
        vm.etch(TacSpx.LP, code);
        vm.etch(TacSpx.TAC, code);
        vm.etch(TacSpx.SPX, code);
        address[] memory v = new address[](1);
        v[0] = address(this);
        pool = new TacSpxPool(v, address(this), bytes32(uint256(1)), ITurns(address(this)),
            1 hours, 1 hours, bytes32(uint256(1)), ITacitV2Hasher(address(this)), 0, 0);
        zap = new TacSpxZap(pool);
        tac.give(address(this), 50);
        spx.give(address(this), 10);
        tac.approve(address(zap), 50);
        spx.approve(address(zap), 10);
    }

    function entry(uint256 n) internal view returns (TacSpxZap.Deposit memory) {
        return TacSpxZap.Deposit(zap.ASSET(), n, n, bytes32(uint256(1)), address(this));
    }

    function testDirect() public {
        lp.give(address(this), 10e10);
        lp.approve(address(zap), 10e10);
        zap.depositLp(entry(10));
        require(lp.balanceOf(address(pool)) == 10e10 && pool.pendingIn(zap.ASSET()) == 10);
    }

    function testMint() public {
        (uint256 a, uint256 b, uint256 out) = zap.quote(50, 10);
        require(a == 20 && b == 10 && out == 10e10);
        zap.migrate(entry(9), 50, 10, block.timestamp);
        require(tac.balanceOf(address(this)) == 30 && spx.balanceOf(address(this)) == 0);
        require(lp.balanceOf(address(this)) == 1e10 && lp.balanceOf(address(pool)) == 9e10);
        require(lp.balanceOf(address(zap)) == 0 && pool.pendingIn(zap.ASSET()) == 9);
    }

    function rejected(TacSpxZap.Deposit memory d, uint256 deadline) internal {
        (bool ok,) = address(zap).call(abi.encodeCall(zap.migrate, (d, 50, 10, deadline)));
        require(!ok && tac.balanceOf(address(this)) == 50 && spx.balanceOf(address(this)) == 10);
        require(pool.pendingIn(zap.ASSET()) == 0 && lp.balanceOf(address(zap)) == 0);
    }

    function testRollback() public {
        rejected(entry(11), block.timestamp);
        rejected(entry(9), block.timestamp - 1);
        TacSpxZap.Deposit memory d = entry(9);
        d.shares = 20;
        rejected(d, block.timestamp);
        d = entry(9);
        d.refund = address(1);
        rejected(d, block.timestamp);
        d = entry(9);
        d.asset = bytes32(uint256(1));
        rejected(d, block.timestamp);
    }
}
