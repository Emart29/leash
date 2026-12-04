// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {TestToken} from "../src/TestToken.sol";
import {LeashPool} from "../src/LeashPool.sol";
import {LeashVault} from "../src/LeashVault.sol";

contract LeashVaultTest is Test {
    TestToken usd;
    TestToken hbar;
    LeashPool pool;
    LeashPool rogue;
    LeashVault vault;
    address owner = address(0xA11CE);
    address agent = address(0xA6E7);
    bytes32 constant DECISION = keccak256("decision-1");

    function setUp() public {
        vm.warp(1_800_000_000);
        usd = new TestToken("Test USD", "tUSD", 6);
        hbar = new TestToken("Test HBAR", "tHBAR", 8);
        pool = new LeashPool(usd, hbar);
        rogue = new LeashPool(usd, hbar);
        usd.mint(address(this), 210_000e6);
        hbar.mint(address(this), 2_000_000e8);
        usd.approve(address(pool), type(uint256).max);
        hbar.approve(address(pool), type(uint256).max);
        usd.approve(address(rogue), type(uint256).max);
        hbar.approve(address(rogue), type(uint256).max);
        pool.addLiquidity(100_000e6, 1_000_000e8);
        rogue.addLiquidity(100_000e6, 1_000_000e8);

        vault = new LeashVault(owner, agent, 100, 0); // 1% max slippage, no cooldown
        usd.mint(address(vault), 10_000e6);
        vm.startPrank(owner);
        vault.setPool(address(pool), true);
        vault.setLimits(address(usd), 100e6, 1_000e6, 1_500e6); // auto 100, approve up to 1,000, 1,500 per day
        vm.stopPrank();
    }

    function _quote(uint256 amountIn) internal view returns (uint256) {
        return pool.getAmountOut(address(usd), amountIn);
    }

    function test_smallTradeRunsAtOnce() public {
        uint256 q = _quote(50e6);
        vm.expectEmit(true, true, true, true);
        emit LeashVault.TradeExecuted(0, address(pool), address(usd), 50e6, q, DECISION, false);
        vm.prank(agent);
        (uint256 id, bool executed) = vault.trade(address(pool), address(usd), 50e6, q, DECISION);
        assertEq(id, 0);
        assertTrue(executed);
        assertEq(hbar.balanceOf(address(vault)), q);
        assertEq(vault.spentToday(address(usd)), 50e6);
        assertEq(uint8(vault.statusOf(0)), uint8(LeashVault.Status.Executed));
    }

    function test_largeTradeWaitsForOwnerThenRuns() public {
        uint256 q = _quote(600e6);
        vm.prank(agent);
        (uint256 id, bool executed) = vault.trade(address(pool), address(usd), 600e6, q, DECISION);
        assertFalse(executed);
        assertEq(hbar.balanceOf(address(vault)), 0);
        assertEq(vault.spentToday(address(usd)), 0);
        assertEq(uint8(vault.statusOf(id)), uint8(LeashVault.Status.Pending));

        vm.prank(owner);
        vault.approve(id);
        assertEq(hbar.balanceOf(address(vault)), q);
        assertEq(vault.spentToday(address(usd)), 600e6);
        assertEq(uint8(vault.statusOf(id)), uint8(LeashVault.Status.Executed));
    }

    function test_ownerCanRejectQueuedTrade() public {
        uint256 q_600e6 = _quote(600e6);
        vm.prank(agent);
        (uint256 id,) = vault.trade(address(pool), address(usd), 600e6, q_600e6, DECISION);
        vm.prank(owner);
        vault.reject(id);
        assertEq(uint8(vault.statusOf(id)), uint8(LeashVault.Status.Rejected));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(LeashVault.NotPending.selector, id));
        vault.approve(id);
        assertEq(usd.balanceOf(address(vault)), 10_000e6);
    }

    function test_refusesTradeOverHardLimit() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(LeashVault.OverHardLimit.selector, 1_001e6, 1_000e6));
        vault.trade(address(pool), address(usd), 1_001e6, 0, DECISION);
    }

    function test_refusesPoolOwnerDidNotAllow() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(LeashVault.PoolNotAllowed.selector, address(rogue)));
        vault.trade(address(rogue), address(usd), 10e6, 0, DECISION);
    }

    function test_refusesTokenWithoutLimits() public {
        hbar.mint(address(vault), 100e8);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(LeashVault.TokenNotAllowed.selector, address(hbar)));
        vault.trade(address(pool), address(hbar), 1e8, 0, DECISION);
    }

    function test_refusesLooseSlippage() public {
        uint256 q = _quote(50e6);
        uint256 floor = (q * 9_900) / 10_000;
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(LeashVault.SlippageTooLoose.selector, floor - 1, floor));
        vault.trade(address(pool), address(usd), 50e6, floor - 1, DECISION);
    }

    function test_dailyCapCountsApprovedTradesAndResetsNextDay() public {
        vm.startPrank(agent);
        (uint256 a,) = vault.trade(address(pool), address(usd), 900e6, _quote(900e6), DECISION);
        vm.stopPrank();
        vm.prank(owner);
        vault.approve(a);
        vm.startPrank(agent);
        vault.trade(address(pool), address(usd), 100e6, _quote(100e6), DECISION);
        (uint256 b,) = vault.trade(address(pool), address(usd), 500e6, _quote(500e6), DECISION);
        vm.stopPrank();
        // 1,000 already spent today; 500 more would pass the 1,500 cap only exactly
        vm.prank(owner);
        vault.approve(b);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(LeashVault.DailyCapExceeded.selector, 1_501e6, 1_500e6));
        vault.trade(address(pool), address(usd), 1e6, 0, DECISION);

        vm.warp(block.timestamp + 1 days);
        uint256 q_1e6 = _quote(1e6);
        vm.prank(agent);
        (, bool executed) = vault.trade(address(pool), address(usd), 1e6, q_1e6, DECISION);
        assertTrue(executed);
    }

    function test_approvalRechecksBudget() public {
        vm.startPrank(agent);
        (uint256 a,) = vault.trade(address(pool), address(usd), 1_000e6, _quote(1_000e6), DECISION);
        (uint256 b,) = vault.trade(address(pool), address(usd), 1_000e6, _quote(1_000e6), DECISION);
        vm.stopPrank();
        vm.startPrank(owner);
        vault.approve(a);
        vm.expectRevert(abi.encodeWithSelector(LeashVault.DailyCapExceeded.selector, 2_000e6, 1_500e6));
        vault.approve(b);
        vm.stopPrank();
    }

    function test_onlyAgentTradesAndOnlyOwnerGoverns() public {
        vm.expectRevert(LeashVault.NotAgent.selector);
        vault.trade(address(pool), address(usd), 1e6, 0, DECISION);
        vm.prank(agent);
        vm.expectRevert(LeashVault.NotOwner.selector);
        vault.setLimits(address(usd), type(uint256).max, type(uint256).max, type(uint256).max);
        vm.prank(agent);
        vm.expectRevert(LeashVault.NotOwner.selector);
        vault.withdraw(address(usd), 1);
    }

    function test_killSwitchStopsAgentAndApprovals() public {
        uint256 q_600e6 = _quote(600e6);
        vm.prank(agent);
        (uint256 id,) = vault.trade(address(pool), address(usd), 600e6, q_600e6, DECISION);
        vm.prank(owner);
        vault.setPaused(true);
        vm.prank(agent);
        vm.expectRevert(LeashVault.IsPaused.selector);
        vault.trade(address(pool), address(usd), 1e6, 0, DECISION);
        vm.prank(owner);
        vm.expectRevert(LeashVault.IsPaused.selector);
        vault.approve(id);
    }

    function test_cooldownSpacesTrades() public {
        vm.prank(owner);
        vault.setGuards(100, 60);
        uint256 q = _quote(10e6);
        vm.prank(agent);
        vault.trade(address(pool), address(usd), 10e6, q, DECISION);
        q = _quote(10e6);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(LeashVault.CoolingDown.selector, block.timestamp + 60));
        vault.trade(address(pool), address(usd), 10e6, q, DECISION);
        vm.warp(block.timestamp + 60);
        vm.prank(agent);
        vault.trade(address(pool), address(usd), 10e6, q, DECISION);
    }

    function test_queuedTradeExpires() public {
        uint256 q_600e6 = _quote(600e6);
        vm.prank(agent);
        (uint256 id,) = vault.trade(address(pool), address(usd), 600e6, q_600e6, DECISION);
        vm.warp(block.timestamp + 1 days + 1);
        assertEq(uint8(vault.statusOf(id)), uint8(LeashVault.Status.Expired));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(LeashVault.ProposalExpired.selector, id));
        vault.approve(id);
    }

    function test_approvalFailsIfPriceMovedPastMinOut() public {
        uint256 q = _quote(600e6);
        vm.prank(agent);
        (uint256 id,) = vault.trade(address(pool), address(usd), 600e6, q, DECISION);
        pool.swap(address(usd), 5_000e6, 0, address(this)); // someone else moves the price
        // the agent's minOut still binds: the swap refuses the worse price instead of filling it
        vm.prank(owner);
        vm.expectPartialRevert(LeashPool.InsufficientOutput.selector);
        vault.approve(id);
        assertEq(uint8(vault.statusOf(id)), uint8(LeashVault.Status.Pending));
    }

    function test_ownerWithdraws() public {
        vm.prank(owner);
        vault.withdraw(address(usd), 1_000e6);
        assertEq(usd.balanceOf(owner), 1_000e6);
    }
}
