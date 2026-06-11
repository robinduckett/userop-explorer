import { describe, expect, test } from "bun:test";
import { encodeFunctionData, parseAbi } from "viem";
import { decodeCalldata } from "./decode.ts";
import { enrichCall, type EnrichServices } from "./enrich.ts";
import type { DecodedCall, ParamNode } from "./types.ts";
import type { TokenInfo } from "./tokens.ts";

const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const ALICE = "0x00000000000000000000000000000000000a11ce";

const FAKE_TOKENS: Record<string, TokenInfo> = {
  [USDC]: { address: USDC, chainId: 1, symbol: "USDC", decimals: 6, name: "USD Coin" },
  [WETH]: { address: WETH, chainId: 1, symbol: "WETH", decimals: 18, name: "Wrapped Ether" },
};
const FAKE_PRICES: Record<string, number> = {
  [USDC]: 1.0,
  [WETH]: 2500,
  "0x0000000000000000000000000000000000000000": 2500,
};

const fakeServices: EnrichServices = {
  getToken: async (address) => FAKE_TOKENS[address.toLowerCase()] ?? null,
  getNative: async () => ({
    address: "0x0000000000000000000000000000000000000000",
    chainId: 1,
    symbol: "ETH",
    decimals: 18,
    name: "Ether",
  }),
  getUsdPrice: async (address) => FAKE_PRICES[address.toLowerCase()] ?? null,
};

function findParam(call: DecodedCall, name: string): ParamNode | undefined {
  const walk = (nodes: ParamNode[]): ParamNode | undefined => {
    for (const n of nodes) {
      if (n.name === name) return n;
      if (n.children) {
        const hit = walk(n.children);
        if (hit) return hit;
      }
      if (n.nested) {
        const hit = walk(n.nested.params);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  return walk(call.params);
}

describe("enrichCall", () => {
  test("direct ERC-20 transfer with known target gets symbol, decimals, USD", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function transfer(address to, uint256 amount)"]),
      functionName: "transfer",
      args: [ALICE, 25_000_000n], // 25 USDC
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1, target: USDC }, fakeServices);
    expect(call.target).toBe(USDC);
    expect(call.targetLabel).toContain("USDC");
    const amount = findParam(call, "amount");
    expect(amount?.hint).toContain("25 USDC");
    expect(amount?.hint).toContain("$25.00");
  });

  test("Safe execTransaction propagates `to` as the nested call's token", async () => {
    const inner = encodeFunctionData({
      abi: parseAbi(["function transfer(address to, uint256 amount)"]),
      functionName: "transfer",
      args: [ALICE, 1_500_000_000_000_000_000n], // 1.5 WETH
    });
    const data = encodeFunctionData({
      abi: parseAbi([
        "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures)",
      ]),
      functionName: "execTransaction",
      args: [WETH, 0n, inner, 0, 0n, 0n, 0n, ALICE, ALICE, "0x"],
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1 }, fakeServices);
    const dataParam = findParam(call, "data");
    expect(dataParam?.nested?.target?.toLowerCase()).toBe(WETH);
    expect(dataParam?.nested?.targetLabel).toContain("WETH");
    const amount = findParam(dataParam!.nested!, "amount");
    expect(amount?.hint).toContain("1.5 WETH");
    expect(amount?.hint).toContain("$3,750");
  });

  test("executeBatch pairs dest[i] with func[i]", async () => {
    const transferData = encodeFunctionData({
      abi: parseAbi(["function transfer(address to, uint256 amount)"]),
      functionName: "transfer",
      args: [ALICE, 5_000_000n],
    });
    const data = encodeFunctionData({
      abi: parseAbi(["function executeBatch(address[] dest, bytes[] func)"]),
      functionName: "executeBatch",
      args: [[USDC, WETH], [transferData, transferData]],
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1 }, fakeServices);
    const func = findParam(call, "func");
    expect(func?.children![0]!.nested?.targetLabel).toContain("USDC");
    expect(func?.children![1]!.nested?.targetLabel).toContain("WETH");
  });

  test("swap struct pairs tokenIn/amountIn and tokenOut/amountOutMinimum", async () => {
    const data = encodeFunctionData({
      abi: parseAbi([
        "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params)",
      ]),
      functionName: "exactInputSingle",
      args: [
        {
          tokenIn: WETH,
          tokenOut: USDC,
          fee: 500,
          recipient: ALICE,
          amountIn: 2_000_000_000_000_000_000n, // 2 WETH
          amountOutMinimum: 4_900_000_000n, // 4900 USDC
          sqrtPriceLimitX96: 0n,
        },
      ],
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1 }, fakeServices);
    expect(findParam(call, "tokenIn")?.hint).toContain("WETH");
    expect(findParam(call, "amountIn")?.hint).toContain("2 WETH");
    expect(findParam(call, "amountIn")?.hint).toContain("$5,000");
    expect(findParam(call, "amountOutMinimum")?.hint).toContain("4900 USDC");
  });

  test("native value transfer annotated in (to, value, data) shape", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function execute(address dest, uint256 value, bytes func)"]),
      functionName: "execute",
      args: [ALICE, 500_000_000_000_000_000n, "0x"], // 0.5 ETH
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1 }, fakeServices);
    const value = findParam(call, "value");
    expect(value?.hint).toContain("0.5 ETH");
    expect(value?.hint).toContain("$1,250");
  });

  test("max uint256 approval keeps its unlimited hint, no token math", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function approve(address spender, uint256 amount)"]),
      functionName: "approve",
      args: [ALICE, 2n ** 256n - 1n],
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1, target: USDC }, fakeServices);
    const amount = findParam(call, "amount");
    expect(amount?.hint).toContain("max uint256");
    expect(amount?.hint).not.toContain("USDC (");
  });
});
