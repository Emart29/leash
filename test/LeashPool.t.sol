// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {TestToken} from "../src/TestToken.sol";
import {LeashPool} from "../src/LeashPool.sol";

contract LeashPoolTest is Test {
    TestToken usdc;
    TestToken hbarx;
    LeashPool pool;
    address trader = address(0xBEEF);

    function setUp() public {
        usdc = new TestToken("Test USD", "tUSD", 6);
        hbarx = new TestToken("Test HBAR", "tHBAR", 8);
        pool = new LeashPool(usdc, hbarx);
        usdc.mint(address(this), 100_000e6);
        hbarx.mint(address(this), 1_000_000e8);
        usdc.approve(address(pool), type(uint256).max);
        hbarx.approve(address(pool), type(uint256).max);
        pool.addLiquidity(100_000e6, 1_000_000e8); // 1 tUSD = 10 tHBAR
        usdc.mint(trader, 1_000e6);
        vm.prank(trader);
        usdc.approve(address(pool), type(uint256).max);
    }

    function test_swapMatchesQuoteAndMovesReserves() public {
        uint256 quote = pool.getAmountOut(address(usdc), 100e6);
        vm.prank(trader);
        uint256 out = pool.swap(address(usdc), 100e6, quote, trader);
        assertEq(out, quote);
        assertEq(hbarx.balanceOf(trader), quote);
        assertEq(pool.reserve0(), 100_100e6);
        assertEq(pool.reserve1(), 1_000_000e8 - quote);
        // 100 tUSD at ~10 tHBAR each, less the 0.3% fee and a little price impact
        assertApproxEqRel(out, 997e8, 0.002e18);
        assertLt(out, 997e8);
    }

    function test_swapRevertsBelowMinOut() public {
        uint256 quote = pool.getAmountOut(address(usdc), 100e6);
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(LeashPool.InsufficientOutput.selector, quote, quote + 1));
        pool.swap(address(usdc), 100e6, quote + 1, trader);
    }

    function test_unknownTokenReverts() public {
        vm.expectRevert(abi.encodeWithSelector(LeashPool.UnknownToken.selector, address(0x1234)));
        pool.getAmountOut(address(0x1234), 1);
    }

    function test_constantProductNeverDecreases() public {
        uint256 kBefore = pool.reserve0() * pool.reserve1();
        vm.prank(trader);
        pool.swap(address(usdc), 500e6, 0, trader);
        assertGe(pool.reserve0() * pool.reserve1(), kBefore);
    }
}
