import type { Abi } from "viem";

const TIMEOUT_MS = 10_000;

/**
 * Fetch a verified contract ABI for `address` on `chainId`.
 * Tries Sourcify first (no API key), then Etherscan v2 if ETHERSCAN_API_KEY
 * is set. Returns null when nothing is found.
 */
export async function fetchVerifiedAbi(
  address: string,
  chainId: number,
): Promise<{ abi: Abi; provider: string } | null> {
  const sourcify = await trySourcify(address, chainId);
  if (sourcify) return { abi: sourcify, provider: "sourcify" };

  const key = process.env.ETHERSCAN_API_KEY;
  if (key) {
    const etherscan = await tryEtherscan(address, chainId, key);
    if (etherscan) return { abi: etherscan, provider: "etherscan" };
  }
  return null;
}

/** Fetch a verified ABI from Sourcify (keyless). */
async function trySourcify(address: string, chainId: number): Promise<Abi | null> {
  try {
    const res = await fetch(
      `https://sourcify.dev/server/v2/contract/${chainId}/${address}?fields=abi`,
      { signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    if (!res.ok) return null;
    const data: any = await res.json();
    return Array.isArray(data?.abi) ? (data.abi as Abi) : null;
  } catch {
    return null;
  }
}

/** Fetch a verified ABI from the Etherscan v2 multi-chain API. */
async function tryEtherscan(address: string, chainId: number, apiKey: string): Promise<Abi | null> {
  try {
    const res = await fetch(
      `https://api.etherscan.io/v2/api?chainid=${chainId}&module=contract&action=getabi&address=${address}&apikey=${apiKey}`,
      { signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    if (!res.ok) return null;
    const data: any = await res.json();
    if (data?.status !== "1" || typeof data.result !== "string") return null;
    return JSON.parse(data.result) as Abi;
  } catch {
    return null;
  }
}
