// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {TestToken} from "../src/TestToken.sol";
import {LeashPool} from "../src/LeashPool.sol";
import {LeashVault} from "../src/LeashVault.sol";

/// @notice Deploys the Leash demo market and vault on Hedera testnet.
/// Env: OWNER_KEY (deployer and vault owner), AGENT_ADDRESS, PRICE_E6 (USD per HBAR x 1e6, from Hedera's exchange rate).
contract DeployHedera is Script {
    function run() external {
        uint256 ownerKey = vm.envUint("OWNER_KEY");
        address owner = vm.addr(ownerKey);
        address agent = vm.envAddress("AGENT_ADDRESS");
        uint256 priceE6 = vm.envUint("PRICE_E6");

        uint256 usdSide = 50_000e6;
        // tHBAR has 8 decimals: amount = usd / price
        uint256 hbarSide = (usdSide * 1e8) / priceE6;

        vm.startBroadcast(ownerKey);
        TestToken usd = new TestToken("Leash Test USD", "tUSD", 6);
        TestToken hbar = new TestToken("Leash Test HBAR", "tHBAR", 8);
        LeashPool pool = new LeashPool(usd, hbar);
        LeashPool unlisted = new LeashPool(usd, hbar);

        usd.mint(owner, 2 * usdSide + 10_000e6);
        hbar.mint(owner, 2 * hbarSide + (10_000e6 * 1e8) / priceE6);
        usd.approve(address(pool), type(uint256).max);
        hbar.approve(address(pool), type(uint256).max);
        usd.approve(address(unlisted), type(uint256).max);
        hbar.approve(address(unlisted), type(uint256).max);
        pool.addLiquidity(usdSide, hbarSide);
        unlisted.addLiquidity(usdSide / 10, hbarSide / 10);

        LeashVault vault = new LeashVault(owner, agent, 100, 60); // 1% max slippage, 60 s between trades
        vault.setPool(address(pool), true);
        vault.setLimits(address(usd), 25e6, 250e6, 500e6);
        vault.setLimits(address(hbar), (25e6 * 1e8) / priceE6, (250e6 * 1e8) / priceE6, (500e6 * 1e8) / priceE6);
        usd.transfer(address(vault), 2_500e6);
        hbar.transfer(address(vault), (2_500e6 * 1e8) / priceE6);

        (bool ok,) = payable(agent).call{value: 30 ether}(""); // 30 HBAR for the agent's gas
        require(ok, "fund agent");
        vm.stopBroadcast();

        console.log("TUSD", address(usd));
        console.log("THBAR", address(hbar));
        console.log("POOL", address(pool));
        console.log("UNLISTED_POOL", address(unlisted));
        console.log("VAULT", address(vault));
    }
}
