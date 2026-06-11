import { describe, expect, test } from "bun:test";
import {
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  parseAbi,
  parseAbiParameters,
} from "viem";
import { decodeCalldata } from "./decode.ts";
import { normalizeCalldata } from "./hex.ts";
import { CalldataInputError, type DecodedCall, type ParamNode } from "./types.ts";

const ALICE = "0x00000000000000000000000000000000000a11ce";
const BOB = "0x0000000000000000000000000000000000000b0b";

function findParam(call: DecodedCall, name: string): ParamNode | undefined {
  const walk = (nodes: ParamNode[]): ParamNode | undefined => {
    for (const n of nodes) {
      if (n.name === name) return n;
      if (n.children) {
        const hit = walk(n.children);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  return walk(call.params);
}

const erc20 = parseAbi(["function transfer(address to, uint256 amount)"]);
const transferData = encodeFunctionData({
  abi: erc20,
  functionName: "transfer",
  args: [ALICE, 1_500_000_000_000_000_000n],
});

describe("normalizeCalldata", () => {
  test("strips whitespace, quotes, 0x", () => {
    expect(normalizeCalldata('  "0xA9059CBB"  ')).toBe("0xa9059cbb");
    expect(normalizeCalldata("a9059cbb")).toBe("0xa9059cbb");
  });
  test("rejects bad hex", () => {
    expect(() => normalizeCalldata("0xzz")).toThrow(CalldataInputError);
    expect(() => normalizeCalldata("0xabc")).toThrow(CalldataInputError);
    expect(() => normalizeCalldata("")).toThrow(CalldataInputError);
  });
});

describe("decodeCalldata", () => {
  test("ERC-20 transfer (bundled signature, offline)", async () => {
    const call = await decodeCalldata(transferData);
    expect(call.functionName).toBe("transfer");
    expect(call.source).toBe("known");
    expect(call.exact).toBe(true);
    expect(findParam(call, "to")?.value?.toLowerCase()).toBe(ALICE);
    expect(findParam(call, "amount")?.value).toBe("1500000000000000000");
    expect(findParam(call, "amount")?.hint).toContain("1.5");
  });

  test("Safe execTransaction → nested ERC-20 approve", async () => {
    const approveData = encodeFunctionData({
      abi: parseAbi(["function approve(address spender, uint256 amount)"]),
      functionName: "approve",
      args: [BOB, 2n ** 256n - 1n],
    });
    const safeAbi = parseAbi([
      "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures)",
    ]);
    const data = encodeFunctionData({
      abi: safeAbi,
      functionName: "execTransaction",
      args: [ALICE, 0n, approveData, 0, 0n, 0n, 0n, BOB, BOB, "0x"],
    });
    const call = await decodeCalldata(data);
    expect(call.functionName).toBe("execTransaction");
    const dataParam = findParam(call, "data");
    expect(dataParam?.nested?.functionName).toBe("approve");
    expect(findParam(dataParam!.nested!, "amount")?.hint).toContain("max uint256");
  });

  test("Multicall3 aggregate3 with nested transfers", async () => {
    const abi = parseAbi([
      "function aggregate3((address target, bool allowFailure, bytes callData)[] calls)",
    ]);
    const data = encodeFunctionData({
      abi,
      functionName: "aggregate3",
      args: [
        [
          { target: ALICE, allowFailure: false, callData: transferData },
          { target: BOB, allowFailure: true, callData: transferData },
        ],
      ],
    });
    const call = await decodeCalldata(data);
    expect(call.functionName).toBe("aggregate3");
    const calls = call.params[0]!;
    expect(calls.children).toHaveLength(2);
    const first = calls.children![0]!;
    const cd = first.children!.find((c) => c.name === "callData");
    expect(cd?.nested?.functionName).toBe("transfer");
  });

  test("Safe multiSend packed batch", async () => {
    const tx = (to: `0x${string}`, data: `0x${string}`) =>
      encodePacked(
        ["uint8", "address", "uint256", "uint256", "bytes"],
        [0, to, 0n, BigInt((data.length - 2) / 2), data],
      );
    const packed = (tx(ALICE, transferData) + tx(BOB, transferData).slice(2)) as `0x${string}`;
    const data = encodeFunctionData({
      abi: parseAbi(["function multiSend(bytes transactions)"]),
      functionName: "multiSend",
      args: [packed],
    });
    const call = await decodeCalldata(data);
    expect(call.functionName).toBe("multiSend");
    const txs = call.params[0]!.children!;
    expect(txs).toHaveLength(2);
    expect(txs[0]!.children!.find((c) => c.name === "data")?.nested?.functionName).toBe("transfer");
  });

  test("ERC-4337 handleOps v0.6 → nested account execute → transfer", async () => {
    const executeData = encodeFunctionData({
      abi: parseAbi(["function execute(address dest, uint256 value, bytes func)"]),
      functionName: "execute",
      args: [ALICE, 0n, transferData],
    });
    const epAbi = parseAbi([
      "function handleOps((address sender, uint256 nonce, bytes initCode, bytes callData, uint256 callGasLimit, uint256 verificationGasLimit, uint256 preVerificationGas, uint256 maxFeePerGas, uint256 maxPriorityFeePerGas, bytes paymasterAndData, bytes signature)[] ops, address beneficiary)",
    ]);
    const data = encodeFunctionData({
      abi: epAbi,
      functionName: "handleOps",
      args: [
        [
          {
            sender: ALICE,
            nonce: 1n,
            initCode: "0x",
            callData: executeData,
            callGasLimit: 100_000n,
            verificationGasLimit: 200_000n,
            preVerificationGas: 50_000n,
            maxFeePerGas: 1_000_000_000n,
            maxPriorityFeePerGas: 1_000_000_000n,
            paymasterAndData: "0x",
            signature: "0x" + "ab".repeat(65),
          },
        ],
        BOB,
      ] as any,
    });
    const call = await decodeCalldata(data);
    expect(call.functionName).toBe("handleOps");
    const cd = findParam(call, "callData");
    expect(cd?.nested?.functionName).toBe("execute");
    const inner = findParam(cd!.nested!, "func");
    expect(inner?.nested?.functionName).toBe("transfer");
  });

  test("Universal Router execute → command plan", async () => {
    const wrapInput = encodeAbiParameters(parseAbiParameters("address, uint256"), [
      ALICE,
      10n ** 18n,
    ]);
    const v3Path = ("0x" +
      "c02aaa39b223fe8d0a0e5c4f27ead9083c756cc2" + // WETH
      "0001f4" + // 0.05%
      "a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48") as `0x${string}`; // USDC
    const swapInput = encodeAbiParameters(
      parseAbiParameters("address, uint256, uint256, bytes, bool"),
      [ALICE, 10n ** 18n, 0n, v3Path, true],
    );
    const data = encodeFunctionData({
      abi: parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline)"]),
      functionName: "execute",
      args: ["0x0b00", [wrapInput, swapInput], 1_750_000_000n],
    });
    const call = await decodeCalldata(data);
    expect(call.functionName).toBe("execute");
    const commands = call.params[0]!;
    expect(commands.children).toHaveLength(2);
    expect(commands.children![0]!.value).toContain("WRAP_ETH");
    expect(commands.children![1]!.value).toContain("V3_SWAP_EXACT_IN");
    const path = commands.children![1]!.children!.find((c) => c.name === "path");
    expect(path?.hint).toContain("0.05%");
    // deadline survives as a top-level param
    expect(call.params.some((p) => p.name === "deadline")).toBe(true);
  });

  test("too-short calldata reports an error instead of throwing", async () => {
    const call = await decodeCalldata("0xab");
    expect(call.error).toContain("shorter than");
  });

  test("bytes holding selectorless ABI data get a guessed nested decode", async () => {
    // a struct passed as opaque bytes, e.g. delegation frameworks
    const blob = encodeAbiParameters(parseAbiParameters("(address, uint256, bytes)[]"), [
      [[ALICE, 7n, "0xdeadbeef"]],
    ]);
    const data = encodeFunctionData({
      abi: parseAbi(["function execute(bytes32 mode, bytes executionData)"]),
      functionName: "execute",
      args: [`0x${"00".repeat(32)}`, blob],
    });
    const call = await decodeCalldata(data);
    expect(call.functionName).toBe("execute");
    const exec = findParam(call, "executionData");
    expect(exec?.nested).toBeDefined();
    expect(exec?.nested?.selector).toBe("(none)");
    expect(exec?.nested?.source).toBe("guessed");
  });

  test("unconsumed trailing data is surfaced, not hidden", async () => {
    const data = (transferData + "deadbeefcafe") as `0x${string}`; // 6-byte suffix tag
    const call = await decodeCalldata(data);
    expect(call.functionName).toBe("transfer");
    expect(call.exact).toBe(false);
    const trailing = call.params.find((p) => p.name === "(trailing data)");
    expect(trailing?.value).toBe("0xdeadbeefcafe");
    expect(trailing?.type).toContain("6 bytes");
  });

  test("packed non-ABI bytes do NOT get a bogus nested decode", async () => {
    // 28-byte packed routing table (not word-aligned after any selector)
    const packed = ("0x" + "00000001000100020001000400010003000300040003000400020004") as `0x${string}`;
    const data = encodeFunctionData({
      abi: parseAbi(["function execute(bytes32 mode, bytes executionData)"]),
      functionName: "execute",
      args: [`0x${"00".repeat(32)}`, packed],
    });
    const call = await decodeCalldata(data);
    const exec = findParam(call, "executionData");
    expect(exec?.nested).toBeUndefined();
  });
});
