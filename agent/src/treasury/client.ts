import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, defineChain, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import official from "@bloxchain/contracts/official-deployed-addresses.json" with { type: "json" };
import {
  GuardController,
  MetaTransactionSigner,
  TxAction,
  assertNetworkIsOfficial,
  metaTxDeadlineFor,
  resolveOfficialNetwork,
  type MetaTransaction,
} from "@bloxchain/sdk";
import { requireEnv } from "../config.js";

export const SEPOLIA_RPC = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
export const sepolia = defineChain({
  id: 11155111,
  name: "Sepolia",
  nativeCurrency: { name: "Sepolia Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [SEPOLIA_RPC] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://eth-sepolia.blockscout.com" } },
});
export const network = resolveOfficialNetwork(official as never, sepolia.id);
assertNetworkIsOfficial(network);

export const publicClient = createPublicClient({ chain: sepolia, transport: http(SEPOLIA_RPC) });

const path = fileURLToPath(new URL("../../../deployments/sepolia.json", import.meta.url));
export type SepoliaDeployment = {
  chainId: number;
  explorer: string;
  owner: Address;
  agent: Address;
  tUSD: Address;
  unlistedToken: Address;
  account?: Address;
  ens?: Record<string, unknown>;
};
export const loadDeployment = (): SepoliaDeployment => JSON.parse(readFileSync(path, "utf8"));
export const saveDeployment = (d: SepoliaDeployment) => writeFileSync(path, JSON.stringify(d, null, 2) + "\n");
export const hasDeployment = () => existsSync(path);

/// Owner signs (never pays gas). Agent is the account's broadcaster: it submits what the owner signed and pays the gas.
export const ownerKey = () => requireEnv("TREASURY_OWNER_PRIVATE_KEY") as Hex;
export const agentKey = () => requireEnv("AGENT_PRIVATE_KEY") as Hex;
export const ownerWallet = () => createWalletClient({ account: privateKeyToAccount(ownerKey()), chain: sepolia, transport: http(SEPOLIA_RPC) });
export const agentWallet = () => createWalletClient({ account: privateKeyToAccount(agentKey()), chain: sepolia, transport: http(SEPOLIA_RPC) });

/// Builds and signs a meta-transaction "request and approve" for `account`, signed by `signer`.
export async function signRequestAndApprove(
  account: Address,
  signer: { address: Address; key: Hex },
  handlerSelector: Hex,
  tx: { target: Address; gasLimit: bigint; operationType: Hex; executionSelector: Hex; executionParams: Hex },
): Promise<MetaTransaction> {
  const reader = new GuardController(publicClient as never, undefined, account, sepolia);
  const metaTxParams = await reader.createMetaTxParams(
    account,
    handlerSelector,
    TxAction.SIGN_META_REQUEST_AND_APPROVE,
    await metaTxDeadlineFor(publicClient as never, 3600),
    0n,
    signer.address,
  );
  const signerClient = new MetaTransactionSigner(publicClient as never, undefined, account, sepolia);
  const unsigned = await signerClient.createUnsignedMetaTransactionForNew(
    { requester: signer.address, value: 0n, ...tx },
    metaTxParams,
  );
  return signerClient.signMetaTransaction(unsigned, signer.address, signer.key);
}
