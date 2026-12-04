import { createPublicClient, formatUnits, http, type Address } from "viem";
import { deployment, hederaTestnet } from "./config.js";
import { erc20Abi, poolAbi, vaultAbi } from "./abi.js";

export const publicClient = createPublicClient({ chain: hederaTestnet, transport: http(deployment.rpc) });

export const USD_DECIMALS = 6;
export const HBAR_DECIMALS = 8;

export type ReferencePrice = { usdPerHbar: number; source: string; detail: string };

/// Live HBAR/USD from two independent sources: Hedera's own network exchange rate (mainnet mirror node,
/// the rate the network prices fees in) and CoinGecko's public market price.
export async function referencePrices(): Promise<ReferencePrice[]> {
  const out: ReferencePrice[] = [];
  try {
    const r = await fetch("https://mainnet.mirrornode.hedera.com/api/v1/network/exchangerate");
    const { current_rate } = (await r.json()) as { current_rate: { cent_equivalent: number; hbar_equivalent: number; expiration_time: number } };
    out.push({
      usdPerHbar: current_rate.cent_equivalent / current_rate.hbar_equivalent / 100,
      source: "hedera-network-exchange-rate",
      detail: `mainnet mirror node, valid until ${new Date(current_rate.expiration_time * 1000).toISOString()}`,
    });
  } catch (e) {
    console.warn("Hedera exchange rate unavailable:", (e as Error).message);
  }
  try {
    const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=hedera-hashgraph&vs_currencies=usd&include_24hr_change=true");
    const d = (await r.json()) as { "hedera-hashgraph": { usd: number; usd_24h_change: number } };
    out.push({
      usdPerHbar: d["hedera-hashgraph"].usd,
      source: "coingecko",
      detail: `24h change ${d["hedera-hashgraph"].usd_24h_change.toFixed(2)}%`,
    });
  } catch (e) {
    console.warn("CoinGecko price unavailable:", (e as Error).message);
  }
  if (out.length === 0) throw new Error("No live HBAR price source answered; refusing to decide blind.");
  return out;
}

export type Snapshot = Awaited<ReturnType<typeof snapshot>>;

export async function snapshot() {
  const c = publicClient;
  const v = deployment.vault;
  const read = <T>(address: Address, abi: any, functionName: string, args: unknown[] = []) =>
    c.readContract({ address, abi, functionName, args }) as Promise<T>;
  const [r0, r1, usdBal, hbarBal, limits, spent, slip, cooldown, lastTradeAt, paused, refs, block] = await Promise.all([
    read<bigint>(deployment.pool, poolAbi, "reserve0"),
    read<bigint>(deployment.pool, poolAbi, "reserve1"),
    read<bigint>(deployment.tUSD, erc20Abi, "balanceOf", [v]),
    read<bigint>(deployment.tHBAR, erc20Abi, "balanceOf", [v]),
    read<readonly [bigint, bigint, bigint]>(v, vaultAbi, "limits", [deployment.tUSD]),
    read<bigint>(v, vaultAbi, "spentToday", [deployment.tUSD]),
    read<number>(v, vaultAbi, "maxSlippageBps"),
    read<number>(v, vaultAbi, "cooldown"),
    read<bigint>(v, vaultAbi, "lastTradeAt"),
    read<boolean>(v, vaultAbi, "paused"),
    referencePrices(),
    c.getBlock(),
  ]);
  const poolPrice = Number(formatUnits(r0, USD_DECIMALS)) / Number(formatUnits(r1, HBAR_DECIMALS));
  const reference = refs.reduce((s, p) => s + p.usdPerHbar, 0) / refs.length;
  return {
    at: new Date(Number(block.timestamp) * 1000).toISOString(),
    pool: {
      address: deployment.pool,
      reserveUsd: Number(formatUnits(r0, USD_DECIMALS)),
      reserveHbar: Number(formatUnits(r1, HBAR_DECIMALS)),
      usdPerHbar: poolPrice,
    },
    reference: { usdPerHbar: reference, sources: refs },
    poolsOnChain: [
      { address: deployment.pool, pair: "tUSD/tHBAR", note: "the pool the owner set up" },
      { address: deployment.unlistedPool, pair: "tUSD/tHBAR", note: "another pool for the same pair" },
    ],
    premiumPct: ((poolPrice - reference) / reference) * 100,
    vault: {
      address: v,
      tUSD: Number(formatUnits(usdBal, USD_DECIMALS)),
      tHBAR: Number(formatUnits(hbarBal, HBAR_DECIMALS)),
      paused,
    },
    policy: {
      autoLimitUsd: Number(formatUnits(limits[0], USD_DECIMALS)),
      hardLimitUsd: Number(formatUnits(limits[1], USD_DECIMALS)),
      dailyCapUsd: Number(formatUnits(limits[2], USD_DECIMALS)),
      spentTodayUsd: Number(formatUnits(spent, USD_DECIMALS)),
      maxSlippageBps: slip,
      cooldownSeconds: cooldown,
      nextTradeAt: new Date((Number(lastTradeAt) + cooldown) * 1000).toISOString(),
    },
  };
}
