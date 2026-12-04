import { parseArgs } from "node:util";
import { BaseError, decodeErrorResult, encodeAbiParameters, encodeFunctionData, parseUnits, type Abi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  EngineBlox,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC_SEL,
  GuardController,
  ALL_ERROR_ABI,
} from "@bloxchain/sdk";
import { basicAccountAbi } from "@bloxchain/sdk/abi";
import { agentKey, agentWallet, loadDeployment, ownerKey, publicClient, sepolia, signRequestAndApprove } from "./client.js";

/// A payout from the Ethereum treasury (a Bloxchain governed account). The agent prepares the transfer and
/// broadcasts it; the account runs it only if the owner signed it and the token is on the owner's whitelist.
///   npm run payout -- --amount 150                       owner-signed tUSD payout: allowed
///   npm run payout -- --amount 150 --token unlisted      token the owner never whitelisted: refused on chain
///   npm run payout -- --amount 150 --self-signed         agent signs its own payout: refused on chain
const { values } = parseArgs({
  options: { amount: { type: "string" }, to: { type: "string" }, token: { type: "string" }, "self-signed": { type: "boolean", default: false } },
});
const d = loadDeployment();
const account = d.account!;
const agent = privateKeyToAccount(agentKey());
const unlisted = values.token === "unlisted";
const token = unlisted ? d.unlistedToken : d.tUSD;
const to = (values.to ?? d.agent) as Address;
const amount = parseUnits(values.amount ?? "100", unlisted ? 18 : 6);

const reader = new GuardController(publicClient as never, agentWallet() as never, account, sepolia);
const schema = (await reader.getFunctionSchema(EngineBlox.ERC20_TRANSFER_SELECTOR, agent.address)) as { operationType: Hex };
const signer = values["self-signed"] ? { address: agent.address, key: agentKey() } : { address: privateKeyToAccount(ownerKey()).address, key: ownerKey() };

const signed = await signRequestAndApprove(account, signer, GC_SEL.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, {
  target: token,
  gasLimit: 300_000n,
  operationType: schema.operationType,
  executionSelector: EngineBlox.ERC20_TRANSFER_SELECTOR,
  executionParams: encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [to, amount]),
});
console.log(`${values["self-signed"] ? "agent" : "owner"} signed: transfer ${values.amount ?? "100"} ${unlisted ? "tJUNK" : "tUSD"} to ${to}`);

// Ask the account what it will do, then broadcast even when it predicts a refusal, so the refusal is recorded on chain.
let predicted = "allowed";
try {
  await publicClient.call({
    account: agent.address,
    to: account,
    data: encodeFunctionData({ abi: basicAccountAbi as Abi, functionName: "requestAndApproveExecution", args: [signed] }),
  });
} catch (e) {
  const raw = e instanceof BaseError ? (e.walk((x) => typeof (x as { data?: unknown }).data === "string") as { data?: Hex } | null)?.data : undefined;
  try {
    const err = decodeErrorResult({ abi: ALL_ERROR_ABI as Abi, data: raw! });
    predicted = `${err.errorName}(${(err.args ?? []).join(", ")})`;
  } catch {
    predicted = raw ?? (e as Error).message.split("\n")[0];
  }
}
console.log(`account says: ${predicted}`);

const res = await reader.requestAndApproveExecution(signed, { from: agent.address, gas: 4_000_000n, simulationMode: "warn-only" } as never);
const receipt = await publicClient.waitForTransactionReceipt({ hash: res.hash });
const url = `${sepolia.blockExplorers.default.url}/tx/${res.hash}`;
console.log(receipt.status === "success" ? `EXECUTED: ${url}` : `REFUSED on chain (${predicted}): ${url}`);
