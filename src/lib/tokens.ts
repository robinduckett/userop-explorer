import { createPublicClient, fallback, getAddress, http, parseAbi, type Chain, type PublicClient } from "viem";
import * as allChains from "viem/chains";

// Preferred public RPCs (viem's per-chain defaults are not all reliable);
// the chain's default transport remains as fallback.
const RPC_OVERRIDES: Record<number, string> = {
  1: "https://ethereum-rpc.publicnode.com",
  10: "https://optimism-rpc.publicnode.com",
  56: "https://bsc-rpc.publicnode.com",
  100: "https://gnosis-rpc.publicnode.com",
  137: "https://polygon-bor-rpc.publicnode.com",
  8453: "https://base-rpc.publicnode.com",
  42161: "https://arbitrum-one-rpc.publicnode.com",
  43114: "https://avalanche-c-chain-rpc.publicnode.com",
  59144: "https://linea-rpc.publicnode.com",
  534352: "https://scroll-rpc.publicnode.com",
  11155111: "https://ethereum-sepolia-rpc.publicnode.com",
};

export interface TokenInfo {
  address: string;
  chainId: number;
  symbol: string;
  decimals: number;
  name?: string;
}

const erc20Abi = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function name() view returns (string)",
]);

const clientCache = new Map<number, PublicClient | null>();
const tokenCache = new Map<string, Promise<TokenInfo | null>>();

/** Find a viem chain definition by id. */
function chainById(id: number): Chain | undefined {
  for (const c of Object.values(allChains)) {
    if (c && typeof c === "object" && "id" in c && (c as Chain).id === id) return c as Chain;
  }
  return undefined;
}

/** Lazily-created viem public client using the chain's default public RPC. */
function clientFor(chainId: number): PublicClient | null {
  if (clientCache.has(chainId)) return clientCache.get(chainId)!;
  const chain = chainById(chainId);
  const httpOpts = { timeout: 8_000, retryCount: 1 } as const;
  const override = RPC_OVERRIDES[chainId];
  const client = chain
    ? createPublicClient({
        chain,
        transport: override ? fallback([http(override, httpOpts), http(undefined, httpOpts)]) : http(undefined, httpOpts),
      })
    : null;
  clientCache.set(chainId, client);
  return client;
}

/**
 * Fetch ERC-20 metadata (symbol/decimals/name) from the chain.
 * Returns null for non-token contracts, EOAs, unknown chains, or RPC failures.
 * Results (including nulls) are cached for the process lifetime.
 */
export function getTokenInfo(address: string, chainId: number): Promise<TokenInfo | null> {
  const key = `${chainId}:${address.toLowerCase()}`;
  const cached = tokenCache.get(key);
  if (cached) return cached;
  const promise = fetchTokenInfo(address, chainId).catch(() => null);
  tokenCache.set(key, promise);
  return promise;
}

/** Uncached on-chain metadata read; null when the address isn't an ERC-20. */
async function fetchTokenInfo(address: string, chainId: number): Promise<TokenInfo | null> {
  const client = clientFor(chainId);
  if (!client) return null;
  const checksummed = getAddress(address);
  const [symbol, decimals, name] = await Promise.allSettled([
    client.readContract({ address: checksummed, abi: erc20Abi, functionName: "symbol" }),
    client.readContract({ address: checksummed, abi: erc20Abi, functionName: "decimals" }),
    client.readContract({ address: checksummed, abi: erc20Abi, functionName: "name" }),
  ]);
  if (symbol.status !== "fulfilled" || decimals.status !== "fulfilled") return null;
  return {
    address: checksummed,
    chainId,
    symbol: symbol.value,
    decimals: decimals.value,
    name: name.status === "fulfilled" ? name.value : undefined,
  };
}

/** The chain's native currency presented as a TokenInfo. */
export async function getNativeCurrency(chainId: number): Promise<TokenInfo | null> {
  const chain = chainById(chainId);
  if (!chain) return null;
  return {
    address: "0x0000000000000000000000000000000000000000",
    chainId,
    symbol: chain.nativeCurrency.symbol,
    decimals: chain.nativeCurrency.decimals,
    name: chain.nativeCurrency.name,
  };
}
