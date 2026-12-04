import { encodeFunctionData, keccak256, parseEventLogs, parseUnits, toHex, zeroAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deployment as hedera } from "../config.js";
import { erc20Abi } from "../abi.js";
import { agentKey, agentWallet, loadDeployment, ownerKey, ownerWallet, publicClient, saveDeployment } from "../treasury/client.js";
import {
  ALL_RESOLVER_ROLES, ENS, LABEL, ROOT, TRADER, TREASURY, accountsValue, consentDomain, consentTypes, dns, factoryAbi,
  identityAbi, interop, namehash, proofValue, registrarAbi, registryAbi, resolverAbi, resolverSalt,
} from "./names.js";

/// Gives the Leash agents their ENSv2 identities on Sepolia:
///   leashai.eth           the project, owned by the human
///   trader.leashai.eth    the trading agent: address, ENSIP-26 agent records, ENSIP-25 link to its ERC-8004 entry,
///                         ENSIP-28 accounts it operates (each with the account's signed consent), ENSIP-31 payment preference
///   treasury.leashai.eth  the Bloxchain governed account
/// The subnames are records in the owner's own Permissioned Resolver (wildcard resolution), and Enhanced Access Control
/// lets the agent write exactly one key, agent-status, on that resolver. Re-running skips finished steps.
const DEMO_URL = "https://emart29.github.io/leash";
const d = loadDeployment();
const owner = privateKeyToAccount(ownerKey());
const agent = privateKeyToAccount(agentKey());
const ens = (d.ens ?? {}) as Record<string, string>;
const save = () => {
  d.ens = ens;
  saveDeployment(d);
};
const wait = (hash: Hex) => publicClient.waitForTransactionReceipt({ hash });

// 1. The agent registers itself in the ERC-8004 identity registry.
if (!ens.erc8004AgentId) {
  const hash = await agentWallet().writeContract({ address: ENS.erc8004Identity, abi: identityAbi, functionName: "register", args: [`${DEMO_URL}/agent.json`] });
  const receipt = await wait(hash);
  const [minted] = parseEventLogs({ abi: identityAbi, eventName: "Transfer", logs: receipt.logs });
  ens.erc8004AgentId = minted.args.tokenId.toString();
  ens.erc8004RegisterTx = hash;
  save();
  console.log(`ERC-8004 agent #${ens.erc8004AgentId} registered in ${hash}`);
}

// 2. Records, signed consents included, written into the resolver in the same transaction that deploys it.
const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 180 * 86_400);
const consent = async (chainId: number) =>
  agent.signTypedData({
    domain: consentDomain(11155111),
    types: consentTypes,
    primaryType: "Consent",
    message: { node: namehash(TRADER), accountChainId: BigInt(chainId), account: agent.address, expiresAt },
  });
const text = (name: string, key: string, value: string) => encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dns(name), key, value] });
const addr = (name: string, a: Address) => encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dns(name), 60n, a] });
const data = (name: string, key: string, value: Hex) => encodeFunctionData({ abi: resolverAbi, functionName: "setData", args: [dns(name), key, value] });

const traderContext = {
  name: TRADER,
  role: "DeFi trading agent on a leash",
  owner: ROOT,
  decides: "Gemini, from live HBAR/USD (Hedera network exchange rate + CoinGecko) and the pool price",
  rules: "LeashVault on Hedera testnet: auto-trade up to the owner's limit, larger trades wait for the owner, everything else is refused on chain",
  hedera: { account: hedera.agentAccountId, vault: hedera.vault, decisionLog: `hcs://${hedera.hcsTopicId}` },
  ethereum: { treasury: TREASURY, canDo: "broadcast owner-signed payouts of whitelisted tokens only" },
  ens: { mayWrite: ["agent-status"] },
};
const calls: Hex[] = [
  addr(ROOT, owner.address),
  text(ROOT, "description", "Leash: rules your AI DeFi agent can't break."),
  text(ROOT, "url", DEMO_URL),
  text(ROOT, "agent-context", `Leash agent fleet. Agents: ${TRADER} (trading), ${TREASURY} (governed treasury). Owner-set rules are enforced on chain.`),
  addr(TRADER, agent.address),
  text(TRADER, "description", "Leash trading agent: trades on Hedera inside the owner's on-chain limits."),
  text(TRADER, "agent-context", JSON.stringify(traderContext)),
  text(TRADER, "agent-endpoint[web]", DEMO_URL),
  text(TRADER, `agent-registration[${interop(11155111, ENS.erc8004Identity)}][${ens.erc8004AgentId}]`, "1"),
  text(TRADER, "agent-status", "registered"),
  text(TRADER, "hedera.account", hedera.agentAccountId),
  data(TRADER, "accounts-chains", toHex(new Uint8Array(0))),
  data(TRADER, "accounts[296]", accountsValue([agent.address])),
  data(TRADER, `accounts[296][${agent.address.toLowerCase()}]`, proofValue(expiresAt, await consent(296))),
  data(TRADER, "accounts[11155111]", accountsValue([agent.address])),
  data(TRADER, `accounts[11155111][${agent.address.toLowerCase()}]`, proofValue(expiresAt, await consent(11155111))),
  data(TRADER, "payment-preference", interop(11155111, d.tUSD)),
  addr(TREASURY, d.account!),
  text(TREASURY, "description", "Leash treasury: a Bloxchain governed account. The agent can only broadcast owner-signed payouts of whitelisted tokens."),
  data(TREASURY, "payment-preference", interop(11155111, d.tUSD)),
];
// accounts-chains: abi.encode(uint256...) of the chains listed above
calls[11] = data(TRADER, "accounts-chains", `0x${(296).toString(16).padStart(64, "0")}${(11155111).toString(16).padStart(64, "0")}`);

if (!ens.resolver) {
  const init = encodeFunctionData({ abi: resolverAbi, functionName: "initialize", args: [[{ account: owner.address, roleBitmap: ALL_RESOLVER_ROLES }], calls] });
  const { result, request } = await publicClient.simulateContract({
    account: owner,
    address: ENS.verifiableFactory,
    abi: factoryAbi,
    functionName: "deployProxy",
    args: [ENS.permissionedResolverImpl, resolverSalt(owner.address), init],
  });
  const hash = await ownerWallet().writeContract({ ...request, gas: 12_000_000n });
  const receipt = await wait(hash);
  if (receipt.status !== "success") throw new Error(`resolver deploy reverted: ${hash}`);
  ens.resolver = result;
  ens.resolverDeployTx = hash;
  save();
  console.log(`resolver ${result} deployed with ${calls.length} records in ${hash}`);
}

// 3. Register leashai.eth (commit-reveal, paid in the Sepolia deployment's mock USDC) pointing at that resolver.
const resolverOf = (await publicClient.readContract({ address: ENS.ethRegistry, abi: registryAbi, functionName: "getResolver", args: [LABEL] })) as Address;
if (resolverOf.toLowerCase() !== ens.resolver.toLowerCase()) {
  const w = ownerWallet();
  const duration = 365n * 86_400n;
  const [base, premium] = (await publicClient.readContract({ address: ENS.ethRegistrar, abi: registrarAbi, functionName: "getRegisterPrice", args: [LABEL, duration, ENS.mockUsdc] })) as [bigint, bigint];
  await wait(await w.writeContract({ address: ENS.mockUsdc, abi: erc20Abi, functionName: "mint", args: [owner.address, base + premium + parseUnits("1", 6)] }));
  await wait(await w.writeContract({ address: ENS.mockUsdc, abi: erc20Abi, functionName: "approve", args: [ENS.ethRegistrar, base + premium] }));
  const secret = keccak256(toHex(`leash-${Date.now()}-${Math.random()}`));
  const args = [LABEL, owner.address, secret, zeroAddress, ens.resolver as Address, duration, `0x${"0".repeat(64)}` as Hex] as const;
  const commitment = (await publicClient.readContract({ address: ENS.ethRegistrar, abi: registrarAbi, functionName: "makeCommitment", args })) as Hex;
  await wait(await w.writeContract({ address: ENS.ethRegistrar, abi: registrarAbi, functionName: "commit", args: [commitment] }));
  console.log("committed; waiting 75 s before the reveal");
  await new Promise((r) => setTimeout(r, 75_000));
  const hash = await w.writeContract({
    address: ENS.ethRegistrar,
    abi: registrarAbi,
    functionName: "register",
    args: [LABEL, owner.address, secret, zeroAddress, ens.resolver as Address, duration, ENS.mockUsdc, args[6]],
    gas: 3_000_000n,
  });
  const receipt = await wait(hash);
  if (receipt.status !== "success") throw new Error(`register reverted: ${hash}`);
  ens.registerTx = hash;
  save();
  console.log(`${ROOT} registered in ${hash}`);
}

// 4. Enhanced Access Control: the agent may write agent-status, and nothing else, on the owner's resolver.
if (!ens.delegateTx) {
  const setter = encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: ["0x", "agent-status", ""] });
  const hash = await ownerWallet().writeContract({ address: ens.resolver as Address, abi: resolverAbi, functionName: "grantSetterRoles", args: [setter, agent.address] });
  await wait(hash);
  ens.delegateTx = hash;
  save();
  console.log(`agent may now set agent-status only: ${hash}`);
}
console.log(`done: https://sepolia.app.ens.domains/${ROOT}`);
