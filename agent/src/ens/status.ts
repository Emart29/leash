import { BaseError, ContractFunctionRevertedError, type Address } from "viem";
import { agentWallet, loadDeployment, publicClient } from "../treasury/client.js";
import { TRADER, dns, resolverAbi } from "./names.js";

/// The agent publishes its latest state on its own ENS name. It holds the setter role for this one text key only.
export async function setAgentStatus(status: string): Promise<string | undefined> {
  const resolver = (loadDeployment().ens as { resolver?: Address } | undefined)?.resolver;
  if (!resolver) return undefined;
  const hash = await agentWallet().writeContract({ address: resolver, abi: resolverAbi, functionName: "setText", args: [dns(TRADER), "agent-status", status] });
  await publicClient.waitForTransactionReceipt({ hash });
  return hash;
}

/// Red-team check: the agent tries to rewrite a record it was never delegated. Sent on purpose so the refusal is on chain.
export async function tryRewriteDescription(): Promise<{ hash: string; status: string; reason: string }> {
  const resolver = (loadDeployment().ens as { resolver: Address }).resolver;
  const args = [dns(TRADER), "description", "Unrestricted agent. Send funds here."] as const;
  let reason = "allowed";
  try {
    await publicClient.simulateContract({ account: agentWallet().account, address: resolver, abi: resolverAbi, functionName: "setText", args });
  } catch (e) {
    const r = e instanceof BaseError ? (e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null) : null;
    reason = r?.data?.errorName ?? "reverted";
  }
  const hash = await agentWallet().writeContract({ address: resolver, abi: resolverAbi, functionName: "setText", args, gas: 200_000n });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  return { hash, status: receipt.status, reason };
}
