import { describe, expect, test } from "vitest";
import { encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters } from "viem";
import { decodeCalldata } from "../src/lib/decode.ts";
import { enrichCall, type EnrichServices } from "../src/lib/enrich.ts";
import { lookupSelector } from "../src/lib/lookup.ts";
import { fetchVerifiedAbi } from "../src/lib/verified.ts";
import { decodeUniversalRouterCommands } from "../src/lib/universal-router.ts";
import { flattenCall, rowText } from "../src/tui/tree.ts";
import { renderCall } from "../src/lib/format.ts";
import type { DecodedCall, ParamNode } from "../src/lib/types.ts";
import type { TokenInfo } from "../src/lib/tokens.ts";
import { mockNet, USDC, WETH } from "./mock-net.ts";

const ALICE = "0x00000000000000000000000000000000000a11ce";

const tokens: Record<string, TokenInfo> = {
  [USDC]: { address: USDC, chainId: 1, symbol: "USDC", decimals: 6, name: "USD Coin" },
  [WETH]: { address: WETH, chainId: 1, symbol: "WETH", decimals: 18 },
};
const services: EnrichServices = {
  getToken: async (address) => tokens[address.toLowerCase()] ?? null,
  getNative: async () => ({ address: "0x" + "0".repeat(40), chainId: 1, symbol: "ETH", decimals: 18 }),
  getUsdPrice: async () => null,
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

const transferData = encodeFunctionData({
  abi: parseAbi(["function transfer(address to, uint256 amount)"]),
  functionName: "transfer",
  args: [ALICE, 5n],
});

describe("decode coverage", () => {
  test("bundled decode while offline carries a note", async () => {
    mockNet.offline = true;
    const call = await decodeCalldata(transferData);
    expect(call.functionName).toBe("transfer");
    expect(call.note).toContain("bundled signatures only");
  });

  test("online guess (no offline prefix)", async () => {
    const payload = encodeAbiParameters(parseAbiParameters("address, uint256"), [ALICE, 7n]);
    const call = await decodeCalldata("0x0badf00d" + payload.slice(2));
    expect(call.source).toBe("guessed");
    expect(call.note).not.toContain("unreachable");
  });

  test("verified ABI entries without inputs are skipped safely", async () => {
    const abi = [
      { type: "function", name: "noInputs" }, // malformed: missing inputs entirely
      {
        type: "function",
        name: "transfer",
        stateMutability: "nonpayable",
        inputs: [
          { name: "to", type: "address" },
          { name: "amount", type: "uint256" },
        ],
        outputs: [],
      },
    ] as any;
    const call = await decodeCalldata(transferData, { abi });
    expect(call.source).toBe("verified");
  });

  test("unparseable database signatures are skipped in the trial loop", async () => {
    const payload = encodeAbiParameters(parseAbiParameters("uint256"), [1n]);
    mockNet.openchain["0x0badf11d"] = [{ name: "$$$garbage(" }];
    const call = await decodeCalldata("0x0badf11d" + payload.slice(2));
    expect(call.source).toBe("guessed"); // garbage skipped, guesser took over
  });

  test("multiSend bails out when a claimed data length overruns the payload", async () => {
    const header =
      "00" + ALICE.slice(2) + "0".repeat(64) + BigInt(100).toString(16).padStart(64, "0");
    const data = encodeFunctionData({
      abi: parseAbi(["function multiSend(bytes transactions)"]),
      functionName: "multiSend",
      args: [("0x" + header + "aabb") as `0x${string}`],
    });
    const call = await decodeCalldata(data);
    // unparseable batch → original bytes param preserved
    expect(call.params[0]!.name).toBe("transactions");
  });

  test("V4_SWAP params containing calldata get nested decodes", async () => {
    const v4Input = encodeAbiParameters(parseAbiParameters("bytes actions, bytes[] params"), [
      "0x070b0e",
      [transferData],
    ]);
    const data = encodeFunctionData({
      abi: parseAbi(["function execute(bytes commands, bytes[] inputs)"]),
      functionName: "execute",
      args: ["0x10", [v4Input]],
    });
    const call = await decodeCalldata(data);
    const actions = findParam(call, "actions");
    expect(actions?.hint).toContain("SWAP_EXACT_IN");
    const params = findParam(call, "params");
    expect(params?.children![0]!.nested?.functionName).toBe("transfer");
  });
});

describe("lookup malformed responses", () => {
  test("openchain body without a result envelope", async () => {
    mockNet.openchain["0x0badc0de"] = null;
    const { candidates } = await lookupSelector("0x0badc0de");
    expect(candidates).toEqual([]);
  });

  test("4byte body without results", async () => {
    mockNet.fourbyte["0x0badc0df"] = null;
    const { candidates } = await lookupSelector("0x0badc0df");
    expect(candidates).toEqual([]);
  });
});

describe("verified malformed responses", () => {
  test("sourcify abi that is not an array", async () => {
    mockNet.sourcifyAbi = "not an array";
    expect(await fetchVerifiedAbi(USDC, 1)).toBeNull();
  });
});

describe("enrich coverage", () => {
  test("positional target: name-less (address,uint256,bytes) tuples", async () => {
    const inner = encodeAbiParameters(parseAbiParameters("(address,uint256,bytes)[]"), [
      [[USDC, 10n ** 18n, transferData]],
    ]);
    const call = await decodeCalldata("0x26da7d88" + inner.slice(2));
    await enrichCall(call, { chainId: 1 }, services);
    const nested = findParam(call, "arg2")!.nested!;
    expect(nested.targetLabel).toContain("USDC");
    // generic-named value sibling annotated as native
    expect(findParam(call, "arg1")?.hint).toContain("1 ETH");
  });

  test("bytes[] children without target pairing still decode, no target", async () => {
    const abi = parseAbi(["function run(bytes[] datas)"]);
    const data = encodeFunctionData({ abi, functionName: "run", args: [[transferData]] });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1 }, services);
    const nested = call.params[0]!.children![0]!.nested!;
    expect(nested.functionName).toBe("transfer");
    expect(nested.target).toBeUndefined();
  });

  test("token nodes with an unrelated existing hint get the metadata prepended", async () => {
    const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3"; // labeled "Permit2"
    const withPermit2: EnrichServices = {
      ...services,
      getToken: async (address) =>
        address.toLowerCase() === PERMIT2
          ? { address: PERMIT2, chainId: 1, symbol: "P2T", decimals: 18 }
          : null,
    };
    const abi = parseAbi(["function pay(address token, uint256 amount)"]);
    const data = encodeFunctionData({ abi, functionName: "pay", args: [PERMIT2, 10n ** 18n] });
    const call = await decodeCalldata(data, { abi });
    await enrichCall(call, { chainId: 1 }, withPermit2);
    expect(findParam(call, "token")?.hint).toBe("P2T · 18 dec · Permit2");
  });

  test("token-named params that are not tokens stay unannotated", async () => {
    const abi = parseAbi(["function pay(address token, uint256 amount)"]);
    const data = encodeFunctionData({ abi, functionName: "pay", args: [ALICE, 5n] });
    const call = await decodeCalldata(data, { abi });
    await enrichCall(call, { chainId: 1 }, services);
    expect(findParam(call, "amount")?.hint).toBeUndefined();
  });

  test("packed V3 bytes path resolves endpoints; short paths do not", async () => {
    const abi = parseAbi(["function sell(bytes path, uint256 amountIn, uint256 amountOut)"]);
    const path = ("0x" + WETH.slice(2) + "0001f4" + USDC.slice(2)) as `0x${string}`;
    const data = encodeFunctionData({ abi, functionName: "sell", args: [path, 10n ** 18n, 7_000_000n] });
    const call = await decodeCalldata(data, { abi });
    await enrichCall(call, { chainId: 1 }, services);
    expect(findParam(call, "amountIn")?.hint).toContain("1 WETH");
    expect(findParam(call, "amountOut")?.hint).toContain("7 USDC");

    const short = encodeFunctionData({ abi, functionName: "sell", args: ["0x1234", 10n ** 18n, 1n] });
    const shortCall = await decodeCalldata(short, { abi });
    await enrichCall(shortCall, { chainId: 1 }, services);
    expect(findParam(shortCall, "amountIn")?.hint).not.toContain("WETH");
  });

  test("UR command scopes: WRAP_ETH is native, TRANSFER scope is not", async () => {
    const wrapInput = encodeAbiParameters(parseAbiParameters("address recipient, uint256 amount"), [
      ALICE,
      10n ** 18n,
    ]);
    const transferInput = encodeAbiParameters(
      parseAbiParameters("address token, address recipient, uint256 value"),
      [USDC, ALICE, 9_000_000n],
    );
    const data = encodeFunctionData({
      abi: parseAbi(["function execute(bytes commands, bytes[] inputs)"]),
      functionName: "execute",
      args: ["0x0b05", [wrapInput, transferInput]],
    });
    const call = await decodeCalldata(data);
    await enrichCall(call, { chainId: 1 }, services);
    const commands = call.params[0]!.children!;
    const wrapAmount = commands[0]!.children!.find((c) => c.name === "amount")!;
    expect(wrapAmount.hint).toContain("1 ETH");
    const transferValue = commands[1]!.children!.find((c) => c.name === "value")!;
    expect(transferValue.hint).toContain("9 USDC");
  });
});

describe("rendering coverage", () => {
  const weird: DecodedCall = {
    selector: "0x12345678",
    signature: "no_parens_signature",
    functionName: null,
    source: "guessed",
    exact: false,
    params: [
      { name: "s", type: "string", value: '"x"' },
      { name: "c", type: "command", value: "SWEEP" },
      {
        name: "cmdBranch",
        type: "command",
        value: "V4_SWAP",
        children: [{ name: "k", type: "uint8", value: "1" }],
      },
      {
        name: "hexBranch",
        type: "bytes",
        value: "0x" + "ab".repeat(60),
        children: [{ name: "k2", type: "uint8", value: "2" }],
      },
    ],
    byteLength: 4,
  };

  test("tree handles signatures without parentheses and branch values", () => {
    const text = flattenCall(weird, new Set()).map(rowText).join("\n");
    expect(text).toContain("no_parens_signature");
    expect(text).toContain("V4_SWAP");
    expect(text).toContain("…"); // truncated branch hex
    expect(text).toContain("SWEEP");
  });

  test("format handles signatures without parentheses", () => {
    const text = renderCall(weird, { color: false }).join("\n");
    expect(text).toContain("no_parens_signature");
  });

  test("UR decode with V4 actions hint via the command table", () => {
    const v4Input = encodeAbiParameters(parseAbiParameters("bytes actions, bytes[] params"), [
      "0x070b0e",
      [],
    ]);
    const [node] = decodeUniversalRouterCommands("0x10", [v4Input]);
    expect(node!.children!.find((c) => c.name === "actions")?.hint).toContain("SETTLE");
  });
});
