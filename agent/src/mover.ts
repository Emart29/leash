import { parseArgs } from "node:util";
import { createWalletClient, http, maxUint256, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deployment, env, hederaTestnet } from "./config.js";
import { erc20Abi, poolAbi } from "./abi.js";
import { publicClient } from "./market.js";

/// Another trader in the market: swaps directly in the pool (not through the vault) to move its price,
/// so the agent has a real gap to react to. Run by the demo operator from the owner's wallet.
///   npm run mover -- --sell-hbar 40000   (pushes the pool price down)
///   npm run mover -- --buy-hbar 2000     (pushes it up, amount in tUSD)
const { values } = parseArgs({ options: { "sell-hbar": { type: "string" }, "buy-hbar": { type: "string" } } });
const account = privateKeyToAccount(env.ownerKey());
const wallet = createWalletClient({ account, chain: hederaTestnet, transport: http(deployment.rpc) });

const sell = values["sell-hbar"];
const tokenIn = sell ? deployment.tHBAR : deployment.tUSD;
const amountIn = sell ? parseUnits(sell, 8) : parseUnits(values["buy-hbar"] ?? "0", 6);
if (amountIn === 0n) throw new Error("Pass --sell-hbar <tHBAR> or --buy-hbar <tUSD>.");

const allowance = await publicClient.readContract({
  address: tokenIn,
  abi: [{ type: "function", name: "allowance", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "uint256" }] }],
  functionName: "allowance",
  args: [account.address, deployment.pool],
});
if (allowance < amountIn) {
  const h = await wallet.writeContract({ address: tokenIn, abi: erc20Abi, functionName: "approve", args: [deployment.pool, maxUint256], gas: 100_000n });
  await publicClient.waitForTransactionReceipt({ hash: h });
}
const hash = await wallet.writeContract({ address: deployment.pool, abi: poolAbi, functionName: "swap", args: [tokenIn, amountIn, 0n, account.address], gas: 300_000n });
await publicClient.waitForTransactionReceipt({ hash });
const [r0, r1] = await Promise.all([
  publicClient.readContract({ address: deployment.pool, abi: poolAbi, functionName: "reserve0" }),
  publicClient.readContract({ address: deployment.pool, abi: poolAbi, functionName: "reserve1" }),
]);
console.log(`moved: ${deployment.explorer}/tx/${hash}; pool now ${(Number(r0) / 1e6 / (Number(r1) / 1e8)).toFixed(5)} USD/HBAR`);
