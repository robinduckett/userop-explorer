import { describe, expect, test } from "vitest";
import { encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters } from "viem";
import { decodeCalldata } from "../src/lib/decode.ts";
import { enrichCall, type EnrichServices } from "../src/lib/enrich.ts";
import { getTokenInfo } from "../src/lib/tokens.ts";
import { normalizeCalldata } from "../src/lib/hex.ts";
import { decodeUniversalRouterCommands } from "../src/lib/universal-router.ts";
import { CalldataInputError, type DecodedCall, type ParamNode } from "../src/lib/types.ts";
import { mockNet, USDC, WETH } from "./mock-net.ts";

const ALICE = "0x00000000000000000000000000000000000a11ce";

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

describe("input sanitization", () => {
  test("0x prefix is optional, any case", () => {
    expect(normalizeCalldata("a9059cbb")).toBe("0xa9059cbb");
    expect(normalizeCalldata("0XA9059CBB")).toBe("0xa9059cbb");
  });

  test("whitespace, newlines, tabs anywhere are stripped", () => {
    expect(normalizeCalldata("  0xa9 05\t9c\r\nbb  ")).toBe("0xa9059cbb");
    expect(normalizeCalldata("a9059cbb\n")).toBe("0xa9059cbb");
    expect(normalizeCalldata("  0xa9059cbb  ")).toBe("0xa9059cbb"); // nbsp
  });

  test("quotes and trailing commas from JSON copy/paste are stripped", () => {
    expect(normalizeCalldata('"0xa9059cbb",')).toBe("0xa9059cbb");
    expect(normalizeCalldata("`0xa9059cbb`")).toBe("0xa9059cbb");
    expect(normalizeCalldata("'a9059cbb'")).toBe("0xa9059cbb");
  });

  test("malformed input gets a clear error", () => {
    expect(() => normalizeCalldata("0x0xa9059cbb")).toThrow(CalldataInputError); // double prefix
    expect(() => normalizeCalldata("ghij")).toThrow(/invalid hex/i);
    expect(() => normalizeCalldata("abc")).toThrow(/odd number/i);
    expect(() => normalizeCalldata("  \n ")).toThrow(/empty/i);
  });

  test("decodeCalldata accepts messy paste end to end", async () => {
    const messy = ' "0XA9059CBB 0000 0000\n0000000000000000ab5801a7d398351b8be11c439e05c5b3\t259aec9b0000000000000000000000000000000000000000000000004563918244f40000" ';
    const call = await decodeCalldata(messy);
    expect(call.functionName).toBe("transfer");
  });
});

describe("enrichment when services fail", () => {
  const throwingServices: EnrichServices = {
    getToken: async () => {
      throw new Error("rpc down");
    },
    getNative: async () => {
      throw new Error("rpc down");
    },
    getUsdPrice: async () => {
      throw new Error("relay down");
    },
  };

  test("every lookup failing leaves the tree un-annotated, never throws", async () => {
    const abi = parseAbi([
      "function go(address token, uint256 amount, address[] path, bytes path2, address dest, uint256 value, bytes func)",
    ]);
    const path = ("0x" + WETH.slice(2) + "0001f4" + USDC.slice(2)) as `0x${string}`;
    const data = encodeFunctionData({
      abi,
      functionName: "go",
      args: [USDC, 5n, [USDC, WETH], path, ALICE, 10n ** 18n, "0x"],
    });
    const call = await decodeCalldata(data, { abi });
    // rename path2 so both pathEndpoints branches see a `path` node
    findParam(call, "path2")!.name = "path";
    await enrichCall(call, { chainId: 1, target: USDC }, throwingServices);
    expect(call.targetLabel).toBeUndefined();
    expect(findParam(call, "amount")?.hint).toBeUndefined();
  });

  test("price lookups failing still leaves token symbols intact", async () => {
    const priceThrows: EnrichServices = {
      getToken: async (address) =>
        address.toLowerCase() === USDC ? { address: USDC, chainId: 1, symbol: "USDC", decimals: 6 } : null,
      getNative: async () => ({ address: "0x" + "0".repeat(40), chainId: 1, symbol: "ETH", decimals: 18 }),
      getUsdPrice: async () => {
        throw new Error("relay down");
      },
    };
    const abi = parseAbi(["function move(address token, uint256 amount, address dest, uint256 value, bytes data)"]);
    const data = encodeFunctionData({
      abi,
      functionName: "move",
      args: [USDC, 7_000_000n, ALICE, 10n ** 18n, "0x"],
    });
    const call = await decodeCalldata(data, { abi });
    await enrichCall(call, { chainId: 1, target: USDC }, priceThrows);
    expect(findParam(call, "amount")?.hint).toBe("7 USDC");
    expect(findParam(call, "value")?.hint).toContain("1 ETH");
  });

  test("ERC-20 amounts survive a failing price lookup", async () => {
    const priceThrows: EnrichServices = {
      getToken: async () => ({ address: USDC, chainId: 1, symbol: "USDC", decimals: 6 }),
      getNative: async () => null,
      getUsdPrice: async () => {
        throw new Error("relay down");
      },
    };
    const data = encodeFunctionData({
      abi: parseAbi(["function transfer(address to, uint256 amount)"]),
      functionName: "transfer",
      args: [ALICE, 3_000_000n],
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1, target: USDC }, priceThrows);
    expect(findParam(call, "amount")?.hint).toContain("3 USDC");
    expect(findParam(call, "amount")?.hint).not.toContain("$");
  });

  test("guessed calls (no function name) with a token target skip amount pairing", async () => {
    const services: EnrichServices = {
      getToken: async () => ({ address: USDC, chainId: 1, symbol: "USDC", decimals: 6 }),
      getNative: async () => null,
      getUsdPrice: async () => null,
    };
    const payload = encodeAbiParameters(parseAbiParameters("address, uint256"), [ALICE, 9n]);
    const call = await decodeCalldata("0x0ddba11c" + payload.slice(2));
    expect(call.functionName).toBeNull();
    await enrichCall(call, { chainId: 1, target: USDC }, services);
    expect(call.targetLabel).toBe("USDC");
  });

  test("astronomical USD products are dropped rather than rendered", async () => {
    const services: EnrichServices = {
      getToken: async () => ({ address: USDC, chainId: 1, symbol: "BIG", decimals: 0 }),
      getNative: async () => null,
      getUsdPrice: async () => Number.MAX_VALUE,
    };
    const abi = parseAbi(["function put(address token, uint256 amount)"]);
    const data = encodeFunctionData({
      abi,
      functionName: "put",
      args: [USDC, 10n ** 60n],
    });
    const call = await decodeCalldata(data, { abi });
    await enrichCall(call, { chainId: 1 }, services);
    const hint = findParam(call, "amount")!.hint!;
    expect(hint).toContain("BIG");
    expect(hint).not.toContain("$");
  });

  test("executeBatch entries with empty calldata are skipped in pairing", async () => {
    const abi = parseAbi(["function executeBatch(address[] dest, bytes[] func)"]);
    const data = encodeFunctionData({ abi, functionName: "executeBatch", args: [[USDC], ["0x"]] });
    const call = await decodeCalldata(data);
    const services: EnrichServices = {
      getToken: async () => null,
      getNative: async () => null,
      getUsdPrice: async () => null,
    };
    await enrichCall(call, { chainId: 1 }, services);
    expect(findParam(call, "func")!.children![0]!.nested).toBeUndefined();
  });
});

describe("token metadata robustness", () => {
  test("invalid addresses resolve to null instead of throwing", async () => {
    expect(await getTokenInfo("not-an-address", 1)).toBeNull();
  });
});

describe("decoder robustness", () => {
  test("non-canonical padding decodes but is not exact and gets no trailing node", async () => {
    // f(bytes) over a payload whose padding bytes are dirty: viem decodes the
    // single data byte, but re-encoding zeroes the padding so prefixes differ
    const { toFunctionSelector } = await import("viem");
    const selector = toFunctionSelector("function f(bytes)");
    mockNet.openchain[selector] = [{ name: "f(bytes)" }];
    const dirty =
      selector +
      "0000000000000000000000000000000000000000000000000000000000000020" +
      "0000000000000000000000000000000000000000000000000000000000000001" +
      "ab" + "ff".repeat(31);
    const call = await decodeCalldata(dirty);
    expect(call.signature).toBe("f(bytes)");
    expect(call.exact).toBe(false);
    expect(call.params.some((p) => p.name === "(trailing data)")).toBe(false);
  });

  test("invalid packed paths and empty action bytes render without hints", () => {
    const badPathInput = encodeAbiParameters(
      parseAbiParameters("address recipient, uint256 amountIn, uint256 amountOutMin, bytes path, bool payerIsUser"),
      [USDC, 1n, 0n, "0x12", true],
    );
    const [v3] = decodeUniversalRouterCommands("0x00", [badPathInput]);
    expect(v3!.children!.find((c) => c.name === "path")?.hint).not.toContain("→");

    const emptyActions = encodeAbiParameters(parseAbiParameters("bytes actions, bytes[] params"), ["0x", []]);
    const [v4] = decodeUniversalRouterCommands("0x10", [emptyActions]);
    expect(v4!.children!.find((c) => c.name === "actions")?.hint).toBeUndefined();
  });
});
