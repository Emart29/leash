import { parseArgs } from "node:util";
import { createWalletClient, formatUnits, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deployment, env, hederaTestnet } from "./config.js";
import { vaultAbi } from "./abi.js";
import { publicClient } from "./market.js";

/// The owner's side of the leash: list trades waiting for approval, approve or reject one, or pull the kill switch.
///   npm run approve              list pending trades
///   npm run approve -- --approve 3
///   npm run approve -- --reject 3
///   npm run approve -- --pause | --unpause
const { values } = parseArgs({
  options: { approve: { type: "string" }, reject: { type: "string" }, pause: { type: "boolean" }, unpause: { type: "boolean" } },
});
const STATUS = ["None", "Pending", "Executed", "Rejected", "Expired"];

const count = (await publicClient.readContract({ address: deployment.vault, abi: vaultAbi, functionName: "proposalCount" })) as bigint;
for (let id = 0n; id < count; id++) {
  const status = (await publicClient.readContract({ address: deployment.vault, abi: vaultAbi, functionName: "statusOf", args: [id] })) as number;
  if (STATUS[status] !== "Pending") continue;
  const p = (await publicClient.readContract({ address: deployment.vault, abi: vaultAbi, functionName: "proposals", args: [id] })) as readonly unknown[];
  const usd = (p[1] as string).toLowerCase() === deployment.tUSD.toLowerCase();
  console.log(`#${id} pending: ${formatUnits(p[2] as bigint, usd ? 6 : 8)} ${usd ? "tUSD" : "tHBAR"} decision ${p[4]}`);
}

const call = values.approve
  ? { functionName: "approve" as const, args: [BigInt(values.approve)] as const }
  : values.reject
    ? { functionName: "reject" as const, args: [BigInt(values.reject)] as const }
    : values.pause || values.unpause
      ? { functionName: "setPaused" as const, args: [Boolean(values.pause)] as const }
      : undefined;
if (call) {
  const wallet = createWalletClient({ account: privateKeyToAccount(env.ownerKey()), chain: hederaTestnet, transport: http(deployment.rpc) });
  const hash = await wallet.writeContract({ address: deployment.vault, abi: vaultAbi, ...call, gas: 600_000n } as never);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`${call.functionName} tx ${deployment.explorer}/tx/${hash} status ${receipt.status}`);
}
