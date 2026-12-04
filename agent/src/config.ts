import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineChain, type Address, type Hex } from "viem";

const deploymentPath = fileURLToPath(new URL("../../deployments/hedera-testnet.json", import.meta.url));
export const deployment = JSON.parse(readFileSync(deploymentPath, "utf8")) as {
  rpc: string;
  mirrorNode: string;
  explorer: string;
  owner: Address;
  agent: Address;
  agentAccountId: string;
  tUSD: Address;
  tHBAR: Address;
  pool: Address;
  unlistedPool: Address;
  vault: Address;
  hcsTopicId?: string;
};

export const hederaTestnet = defineChain({
  id: 296,
  name: "Hedera Testnet",
  nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
  rpcUrls: { default: { http: [deployment.rpc] } },
  blockExplorers: { default: { name: "HashScan", url: deployment.explorer } },
});

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Put it in the environment (see .env.example).`);
  return value;
}

export const env = {
  agentKey: () => requireEnv("AGENT_PRIVATE_KEY") as Hex,
  ownerKey: () => requireEnv("OWNER_PRIVATE_KEY") as Hex,
  geminiKey: () => requireEnv("GEMINI_API_KEY"),
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-3-flash-preview",
  llmProvider: (process.env.LLM_PROVIDER ?? "gemini") as "gemini" | "openai-compatible",
  llm: () => ({ baseUrl: requireEnv("LLM_BASE_URL"), apiKey: process.env.LLM_API_KEY ?? "", model: requireEnv("LLM_MODEL") }),
  topicId: () => process.env.HCS_TOPIC_ID ?? deployment.hcsTopicId ?? requireEnv("HCS_TOPIC_ID"),
};
