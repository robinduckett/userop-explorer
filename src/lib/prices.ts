/** USD prices via the open Relay.link API (no key required). */

export const NATIVE_ADDRESS = "0x0000000000000000000000000000000000000000";

const priceCache = new Map<string, Promise<number | null>>();
const TIMEOUT_MS = 8_000;

/**
 * USD price for a token (or the chain's native currency when passed
 * NATIVE_ADDRESS). Returns null when Relay doesn't know the asset.
 */
export function getUsdPrice(address: string, chainId: number): Promise<number | null> {
  const key = `${chainId}:${address.toLowerCase()}`;
  const cached = priceCache.get(key);
  if (cached) return cached;
  const promise = fetchPrice(address, chainId).catch(() => null);
  priceCache.set(key, promise);
  return promise;
}

/** Uncached Relay price fetch; null on any failure or unknown asset. */
async function fetchPrice(address: string, chainId: number): Promise<number | null> {
  const res = await fetch(
    `https://api.relay.link/currencies/token/price?address=${address}&chainId=${chainId}`,
    { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json" } },
  );
  if (!res.ok) return null;
  const data: any = await res.json();
  return Number.isFinite(data?.price) ? data.price : null;
}
