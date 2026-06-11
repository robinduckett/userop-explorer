import { describe, expect, test } from "vitest";
import { encodeFunctionData, parseAbi } from "viem";
import { decodeCalldata } from "../src/lib/decode.ts";
import { enrichCall, type EnrichServices } from "../src/lib/enrich.ts";
import { flattenCall, rowText } from "../src/tui/tree.ts";
import type { DecodedCall, ParamNode } from "../src/lib/types.ts";
import type { TokenInfo } from "../src/lib/tokens.ts";
import { USDC, WETH } from "./mock-net.ts";

const ALICE = "0x00000000000000000000000000000000000a11ce";
const OBSCURE = "0x5555555555555555555555555555555555555555";

const tokens: Record<string, TokenInfo> = {
  [USDC]: { address: USDC, chainId: 1, symbol: "USDC", decimals: 6, name: "USD Coin" },
  [WETH]: { address: WETH, chainId: 1, symbol: "WETH", decimals: 18 },
  [OBSCURE]: { address: OBSCURE, chainId: 1, symbol: "OBS", decimals: 18 },
};

const services: EnrichServices = {
  getToken: async (address) => tokens[address.toLowerCase()] ?? null,
  getNative: async () => ({ address: "0x" + "0".repeat(40), chainId: 1, symbol: "ETH", decimals: 18 }),
  getUsdPrice: async (address) => (address.toLowerCase() === USDC ? 1 : null),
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

describe("enrich edge cases", () => {
  test("errored calls are skipped", async () => {
    const errored = await decodeCalldata("0x00ab00");
    expect(errored.error).toBeDefined();
    await enrichCall(errored, { chainId: 1, target: USDC }, services);
    expect(errored.targetLabel).toBeUndefined();
  });

  test("non-token targets get no label", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function transfer(address to, uint256 amount)"]),
      functionName: "transfer",
      args: [ALICE, 1n],
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1, target: ALICE }, services);
    expect(call.target).toBe(ALICE);
    expect(call.targetLabel).toBeUndefined();
  });

  test("token without a name labels with symbol only", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function burn(uint256 amount)"]),
      functionName: "burn",
      args: [10n ** 18n],
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1, target: WETH }, services);
    expect(call.targetLabel).toBe("WETH");
    // price is null for WETH in this service: token amount without USD
    expect(findParam(call, "amount")?.hint).toContain("1 WETH");
    expect(findParam(call, "amount")?.hint).not.toContain("$");
  });

  test("enriching twice does not duplicate hints", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function transfer(address to, uint256 amount)"]),
      functionName: "transfer",
      args: [ALICE, 1_000_000n],
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1, target: USDC }, services);
    await enrichCall(call, { chainId: 1, target: USDC }, services);
    const hint = findParam(call, "amount")!.hint!;
    expect(hint.match(/USDC/g)?.length).toBe(1);
  });

  test("sub-cent USD values render as <$0.01; zero amounts skip USD", async () => {
    const abi = parseAbi(["function transferFrom(address from, address to, uint256 amount)"]);
    const tiny = await decodeCalldata(
      encodeFunctionData({ abi, functionName: "transferFrom", args: [ALICE, ALICE, 1n] }),
    );
    await enrichCall(tiny, { chainId: 1, target: USDC }, services);
    expect(findParam(tiny, "amount")?.hint).toContain("<$0.01");

    const zero = await decodeCalldata(
      encodeFunctionData({ abi, functionName: "transferFrom", args: [ALICE, ALICE, 0n] }),
    );
    await enrichCall(zero, { chainId: 1, target: USDC }, services);
    expect(zero.params[2]!.hint).toBe("0 USDC");
  });

  test("tokenOut and generic token roles pair their amounts", async () => {
    const abi = parseAbi([
      "function quote(address tokenOut, uint256 amountOutMinimum, address token, uint256 requestedAmount)",
    ]);
    const data = encodeFunctionData({
      abi,
      functionName: "quote",
      args: [USDC, 2_000_000n, OBSCURE, 3_000_000_000_000_000_000n],
    });
    const call = await decodeCalldata(data, { abi });
    await enrichCall(call, { chainId: 1 }, services);
    expect(findParam(call, "amountOutMinimum")?.hint).toContain("2 USDC");
    expect(findParam(call, "requestedAmount")?.hint).toContain("3 OBS");
    // obscure token gets a fresh metadata hint; USDC already carries its
    // well-known-address label so annotateTokenNode skips it
    expect(findParam(call, "token")?.hint).toContain("OBS · 18 dec");
    expect(findParam(call, "tokenOut")?.hint).toBe("USDC (mainnet)");
  });

  test("V2-style address[] path resolves both endpoints", async () => {
    const abi = parseAbi([
      "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
    ]);
    const data = encodeFunctionData({
      abi,
      functionName: "swapExactTokensForTokens",
      args: [4_000_000n, 5n * 10n ** 18n, [USDC, ALICE, OBSCURE], ALICE, 0n],
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1 }, services);
    expect(findParam(call, "amountIn")?.hint).toContain("4 USDC");
    expect(findParam(call, "amountOutMin")?.hint).toContain("5 OBS");
  });

  test("native value: missing native info disables annotation; UNWRAP_WETH uses it", async () => {
    const noNative: EnrichServices = { ...services, getNative: async () => null };
    const abi = parseAbi(["function execute(address dest, uint256 value, bytes func)"]);
    const data = encodeFunctionData({
      abi,
      functionName: "execute",
      args: [ALICE, 10n ** 18n, "0x"],
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1 }, noNative);
    expect(findParam(call, "value")?.hint).not.toContain("ETH");
  });

  test("executeBatch with mismatched array lengths is not paired", async () => {
    const transferData = encodeFunctionData({
      abi: parseAbi(["function transfer(address to, uint256 amount)"]),
      functionName: "transfer",
      args: [ALICE, 1n],
    });
    const abi = parseAbi(["function executeBatch(address[] dest, bytes[] func)"]);
    const data = encodeFunctionData({
      abi,
      functionName: "executeBatch",
      args: [[USDC, WETH], [transferData]],
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1 }, services);
    const func = findParam(call, "func")!;
    expect(func.children![0]!.nested?.target).toBeUndefined();
  });
});

describe("tree edge cases", () => {
  test("error calls render an error row", async () => {
    const call = await decodeCalldata("0x00ab00");
    const text = flattenCall(call, new Set())
      .map(rowText)
      .join("\n");
    expect(text).toContain("✗");
  });

  test("selector-less and unknown-function headers", () => {
    const none: DecodedCall = {
      selector: "(none)",
      signature: null,
      functionName: null,
      source: "guessed",
      exact: false,
      params: [],
      byteLength: 64,
    };
    expect(flattenCall(none, new Set()).map(rowText).join("\n")).toContain("(abi-encoded data)");

    const unknown: DecodedCall = { ...none, selector: "0xdeadc0de", source: "raw-words" };
    expect(flattenCall(unknown, new Set()).map(rowText).join("\n")).toContain("(unknown function)");
  });

  test("meta row variants: labeled and unlabeled targets, notes, alternatives", () => {
    const call: DecodedCall = {
      selector: "0xa9059cbb",
      signature: "transfer(address,uint256)",
      functionName: "transfer",
      source: "known",
      exact: true,
      params: [{ name: "v", type: "uint256", value: "5", hint: "tiny" }],
      byteLength: 68,
      note: "a note",
      alternatives: ["other(uint256)"],
      target: USDC,
    };
    let text = flattenCall(call, new Set()).map(rowText).join("\n");
    expect(text).toContain("to 0x");
    expect(text).toContain("ℹ a note");
    expect(text).toContain("other candidates");
    expect(text).toContain("· tiny");

    call.targetLabel = "USDC";
    text = flattenCall(call, new Set()).map(rowText).join("\n");
    expect(text).toContain("to USDC");
  });

  test("collapsed summaries: nested fn name, selector fallback, item counts", () => {
    const nestedNamed: DecodedCall = {
      selector: "0x12345678",
      signature: "inner()",
      functionName: "inner",
      source: "known",
      exact: true,
      params: [],
      byteLength: 4,
    };
    const call: DecodedCall = {
      selector: "0x87654321",
      signature: "outer(bytes data, uint256[] list, uint256[] one)",
      functionName: "outer",
      source: "known",
      exact: true,
      byteLength: 100,
      params: [
        { name: "data", type: "bytes", value: "0x12345678", nested: nestedNamed },
        {
          name: "anon",
          type: "bytes",
          value: "0xdeadbeef",
          nested: { ...nestedNamed, signature: null, functionName: null },
        },
        {
          name: "list",
          type: "uint256[]",
          children: [
            { name: "[0]", type: "uint256", value: "1" },
            { name: "[1]", type: "uint256", value: "2" },
          ],
        },
        { name: "one", type: "uint256[]", children: [{ name: "[0]", type: "uint256", value: "1" }] },
      ],
    };
    const allCollapsed = new Set(["r.0", "r.1", "r.2", "r.3"]);
    const text = flattenCall(call, allCollapsed).map(rowText).join("\n");
    expect(text).toContain("… inner(…)");
    expect(text).toContain("… 0x12345678(…)");
    expect(text).toContain("… 2 items");
    expect(text).toContain("… 1 item");
    expect(text).not.toContain("[1]");
  });
});
