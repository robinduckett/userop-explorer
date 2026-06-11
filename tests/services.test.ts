import { describe, expect, test, vi, afterEach } from "vitest";
import { getUsdPrice, NATIVE_ADDRESS } from "../src/lib/prices.ts";
import { getNativeCurrency, getTokenInfo } from "../src/lib/tokens.ts";
import { fetchVerifiedAbi } from "../src/lib/verified.ts";
import { lookupSelector } from "../src/lib/lookup.ts";
import { mockNet, USDC, NOT_A_TOKEN } from "./mock-net.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("prices", () => {
  test("returns the USD price for a known token", async () => {
    expect(await getUsdPrice(USDC, 1)).toBe(1.0);
    expect(await getUsdPrice(NATIVE_ADDRESS, 1)).toBe(2500);
  });

  test("returns null for unknown assets (HTTP 400)", async () => {
    expect(await getUsdPrice(NOT_A_TOKEN, 1)).toBeNull();
  });

  test("returns null when the price field is not a number", async () => {
    const FRESH = "0x9999999999999999999999999999999999999999";
    mockNet.prices[`1:${FRESH}`] = NaN; // serializes to null in JSON
    expect(await getUsdPrice(FRESH, 1)).toBeNull();
  });

  test("returns null when offline", async () => {
    mockNet.offline = true;
    expect(await getUsdPrice("0x2222222222222222222222222222222222222222", 1)).toBeNull();
  });

  test("caches results per token+chain", async () => {
    const before = mockNet.log.length;
    await getUsdPrice(USDC, 1);
    await getUsdPrice(USDC.toUpperCase().replace("0X", "0x"), 1);
    expect(mockNet.log.length).toBe(before); // first call earlier in suite cached it
  });
});

describe("tokens", () => {
  test("reads symbol/decimals/name on-chain", async () => {
    const info = await getTokenInfo(USDC, 1);
    expect(info).toMatchObject({ symbol: "USDC", decimals: 6, name: "USD Coin", chainId: 1 });
  });

  test("token without a name() still resolves", async () => {
    const NO_NAME = "0x3333333333333333333333333333333333333333";
    mockNet.tokens[`1:${NO_NAME}`] = { symbol: "NONAME", decimals: 8 };
    const info = await getTokenInfo(NO_NAME, 1);
    expect(info).toMatchObject({ symbol: "NONAME", decimals: 8 });
    expect(info?.name).toBeUndefined();
  });

  test("non-token contract returns null", async () => {
    expect(await getTokenInfo(NOT_A_TOKEN, 1)).toBeNull();
  });

  test("token whose decimals() reverts returns null", async () => {
    const BAD = "0x4444444444444444444444444444444444444444";
    mockNet.tokens[`1:${BAD}`] = { symbol: "BAD", decimals: -1 };
    expect(await getTokenInfo(BAD, 1)).toBeNull();
  });

  test("unknown chain id returns null", async () => {
    // NB: 999999999 is a real chain (Zora Sepolia) — use an id viem can't know
    expect(await getTokenInfo(USDC, 123_456_789)).toBeNull();
  });

  test("chains without an RPC override use the default transport", async () => {
    // zora (7777777) has no entry in RPC_OVERRIDES; the mock answers any RPC
    const info = await getTokenInfo(USDC, 7777777);
    expect(info?.symbol).toBe("USDC");
  });

  test("results (and nulls) are cached", async () => {
    await getTokenInfo(USDC, 1);
    const before = mockNet.log.length;
    await getTokenInfo(USDC, 1);
    expect(mockNet.log.length).toBe(before);
  });

  test("native currency from the chain definition", async () => {
    const eth = await getNativeCurrency(1);
    expect(eth).toMatchObject({ symbol: "ETH", decimals: 18, address: NATIVE_ADDRESS });
    expect(await getNativeCurrency(123_456_789)).toBeNull();
  });
});

describe("verified ABIs", () => {
  const erc20Abi = [
    { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [], outputs: [] },
  ];

  test("sourcify hit", async () => {
    mockNet.sourcifyAbi = erc20Abi;
    const result = await fetchVerifiedAbi(USDC, 1);
    expect(result?.provider).toBe("sourcify");
    expect(result?.abi).toHaveLength(1);
  });

  test("etherscan fallback when sourcify misses and a key is set", async () => {
    vi.stubEnv("ETHERSCAN_API_KEY", "test-key");
    mockNet.etherscanAbi = erc20Abi;
    const result = await fetchVerifiedAbi(USDC, 1);
    expect(result?.provider).toBe("etherscan");
  });

  test("etherscan skipped without a key", async () => {
    mockNet.etherscanAbi = erc20Abi;
    expect(await fetchVerifiedAbi(USDC, 1)).toBeNull();
  });

  test("etherscan unverified contract returns null", async () => {
    vi.stubEnv("ETHERSCAN_API_KEY", "test-key");
    expect(await fetchVerifiedAbi(USDC, 1)).toBeNull();
  });

  test("etherscan malformed ABI JSON returns null", async () => {
    vi.stubEnv("ETHERSCAN_API_KEY", "test-key");
    mockNet.etherscanAbi = "this is not json";
    expect(await fetchVerifiedAbi(USDC, 1)).toBeNull();
  });

  test("HTTP errors return null from both providers", async () => {
    vi.stubEnv("ETHERSCAN_API_KEY", "test-key");
    mockNet.status = 500;
    expect(await fetchVerifiedAbi(USDC, 1)).toBeNull();
  });

  test("network failure returns null", async () => {
    mockNet.offline = true;
    expect(await fetchVerifiedAbi(USDC, 1)).toBeNull();
  });
});

describe("lookupSelector", () => {
  test("bundled signatures merge with database results, deduped", async () => {
    const { candidates, offline } = await lookupSelector("0xa9059cbb");
    expect(offline).toBe(false);
    const sources = candidates.map((c) => c.source);
    expect(sources[0]).toBe("known");
    // canned 4byte canonical transfer(address,uint256) collapses into the bundled one
    const transferCount = candidates.filter((c) => c.signature.startsWith("transfer(")).length;
    expect(transferCount).toBe(1);
    // the spam signature survives as its own candidate
    expect(candidates.some((c) => c.signature.includes("many_msg_babbage"))).toBe(true);
  });

  test("openchain-only selector", async () => {
    const { candidates } = await lookupSelector("0x1249c58b");
    expect(candidates).toEqual([{ signature: "mint()", source: "openchain" }]);
  });

  test("unknown selector yields no candidates", async () => {
    const { candidates, offline } = await lookupSelector("0xdeadc0de");
    expect(candidates).toEqual([]);
    expect(offline).toBe(false);
  });

  test("unparseable signatures still dedupe via the fallback key", async () => {
    mockNet.openchain["0xbadbadba"] = [{ name: "$$$garbage(" }, { name: "$$$garbage(" }];
    const { candidates } = await lookupSelector("0xbadbadba");
    expect(candidates).toHaveLength(1);
  });

  test("empty names are filtered", async () => {
    mockNet.openchain["0xfeedfeed"] = [{ name: "" }];
    mockNet.fourbyte["0xfeedfeed"] = [{ id: 1, text_signature: "" }];
    const { candidates } = await lookupSelector("0xfeedfeed");
    expect(candidates).toEqual([]);
  });

  test("offline: both sources fail, nothing cached", async () => {
    mockNet.offline = true;
    const first = await lookupSelector("0xcafecaf1");
    expect(first.offline).toBe(true);
    mockNet.offline = false;
    mockNet.openchain["0xcafecaf1"] = [{ name: "wake()" }];
    const second = await lookupSelector("0xcafecaf1");
    expect(second.offline).toBe(false);
    expect(second.candidates).toHaveLength(1);
  });

  test("HTTP failures count as offline", async () => {
    mockNet.status = 503;
    const { offline } = await lookupSelector("0xcafecaf2");
    expect(offline).toBe(true);
  });

  test("successful lookups are cached", async () => {
    await lookupSelector("0x1249c58b");
    const before = mockNet.log.length;
    const { candidates } = await lookupSelector("0x1249c58b");
    expect(candidates).toHaveLength(1);
    expect(mockNet.log.length).toBe(before);
  });
});
