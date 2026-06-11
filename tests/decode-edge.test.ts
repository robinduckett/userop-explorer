import { describe, expect, test } from "vitest";
import { encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters } from "viem";
import { decodeCalldata } from "../src/lib/decode.ts";
import type { DecodedCall, ParamNode } from "../src/lib/types.ts";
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

const transferData = encodeFunctionData({
  abi: parseAbi(["function transfer(address to, uint256 amount)"]),
  functionName: "transfer",
  args: [ALICE, 5n],
});

describe("decode edge cases", () => {
  test("bare zero-arg selector resolves via the databases", async () => {
    const call = await decodeCalldata("0x1249c58b");
    expect(call.functionName).toBe("mint");
    expect(call.source).toBe("openchain");
    expect(call.params).toEqual([]);
  });

  test("verified ABI wins; malformed entries are skipped", async () => {
    const abi = [
      { type: "event", name: "Noise", inputs: [] },
      { type: "function", name: "broken", stateMutability: "view", inputs: [{ type: "tuple" }], outputs: [] },
      {
        type: "function",
        name: "transfer",
        stateMutability: "nonpayable",
        inputs: [
          { name: "dst", type: "address" },
          { name: "rawAmount", type: "uint256" },
        ],
        outputs: [],
      },
    ] as any;
    const call = await decodeCalldata(transferData, { abi });
    expect(call.source).toBe("verified");
    expect(call.signature).toContain("dst");
  });

  test("a later exact match displaces an earlier inexact best into alternatives", async () => {
    // the transfer selector carrying ABI-encoded (bytes): the bundled transfer
    // signature decodes inexactly, the colliding func_2093253501(bytes) exactly
    const payload = encodeAbiParameters(parseAbiParameters("bytes"), [
      ("0x5afe" + "00".repeat(62)) as `0x${string}`,
    ]);
    const call = await decodeCalldata("0xa9059cbb" + payload.slice(2));
    expect(call.signature).toBe("func_2093253501(bytes)");
    expect(call.exact).toBe(true);
    expect(call.alternatives).toContain("transfer(address to, uint256 amount)");
  });

  test("guessed decode notes when the databases were unreachable", async () => {
    mockNet.offline = true;
    const payload = encodeAbiParameters(parseAbiParameters("address, uint256"), [ALICE, 7n]);
    const call = await decodeCalldata("0x9f8e7d6c" + payload.slice(2));
    expect(call.source).toBe("guessed");
    expect(call.note).toContain("unreachable");
  });

  test("misaligned unknown data falls back to raw words", async () => {
    const call = await decodeCalldata("0xdeadc0de" + "ab".repeat(7));
    expect(call.source).toBe("raw-words");
    expect(call.params).toHaveLength(1);
    expect(call.params[0]!.type).toBe("7 bytes");
    expect(call.note).toContain("Unknown selector");
  });

  test("raw words note the offline state", async () => {
    mockNet.offline = true;
    const call = await decodeCalldata("0xdeadc0df" + "ab".repeat(7));
    expect(call.source).toBe("raw-words");
    expect(call.note).toContain("unreachable");
  });

  test("selector-less ABI blob decodes at the top level", async () => {
    // first 4 bytes (zero padding) are no known selector and misalign the guesser
    const blob = encodeAbiParameters(parseAbiParameters("(address, uint256, bytes)[]"), [
      [[ALICE, 1n, "0xbeef"]],
    ]);
    const call = await decodeCalldata(blob);
    expect(call.selector).toBe("(none)");
    expect(call.source).toBe("guessed");
  });

  test("maxDepth stops nested descent", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function execute(address dest, uint256 value, bytes func)"]),
      functionName: "execute",
      args: [ALICE, 0n, transferData],
    });
    const call = await decodeCalldata(data, { maxDepth: 0 });
    expect(findParam(call, "func")?.nested).toBeUndefined();
  });

  test("nested bytes of an unknown 4-byte selector stay raw", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function execute(address dest, uint256 value, bytes func)"]),
      functionName: "execute",
      args: [ALICE, 0n, "0xdeadc0de"],
    });
    const call = await decodeCalldata(data);
    expect(findParam(call, "func")?.nested).toBeUndefined();
  });

  test("nested misaligned data with a known signature is accepted (suffix tags)", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function execute(address dest, uint256 value, bytes func)"]),
      functionName: "execute",
      args: [ALICE, 0n, (transferData + "802180") as `0x${string}`],
    });
    const call = await decodeCalldata(data);
    expect(findParam(call, "func")?.nested?.functionName).toBe("transfer");
  });

  test("nested misaligned data matching only a database signature is rejected", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function execute(address dest, uint256 value, bytes func)"]),
      functionName: "execute",
      args: [ALICE, 0n, "0x1249c58bff"], // mint() + junk byte → openchain source, misaligned
    });
    const call = await decodeCalldata(data);
    expect(findParam(call, "func")?.nested).toBeUndefined();
  });

  test("nested raw blob rejects flat word runs", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function execute(bytes32 mode, bytes executionData)"]),
      functionName: "execute",
      args: [("0x" + "00".repeat(32)) as `0x${string}`, ("0x" + "ff".repeat(64)) as `0x${string}`],
    });
    const call = await decodeCalldata(data);
    expect(findParam(call, "executionData")?.nested).toBeUndefined();
  });

  test("multiSend: ETH-only transfer, delegatecall, and trailing garbage", async () => {
    const tx = (operation: string, to: string, value: bigint, data: string) => {
      const dataLen = (data.length - 2) / 2;
      return (
        operation +
        to.slice(2) +
        value.toString(16).padStart(64, "0") +
        dataLen.toString(16).padStart(64, "0") +
        data.slice(2)
      );
    };
    const packed = ("0x" +
      tx("00", ALICE, 10n ** 18n, "0x") +
      tx("01", USDC, 0n, transferData) +
      "abcd") as `0x${string}`;
    const data = encodeFunctionData({
      abi: parseAbi(["function multiSend(bytes transactions)"]),
      functionName: "multiSend",
      args: [packed],
    });
    const call = await decodeCalldata(data);
    const txs = call.params[0]!.children!;
    expect(txs[0]!.type).toBe("call");
    expect(txs[1]!.type).toBe("delegatecall");
    expect(txs[1]!.children!.find((c) => c.name === "data")?.nested?.functionName).toBe("transfer");
    expect(txs[2]!.name).toBe("(trailing)");
  });

  test("multiSend with undersized payload keeps the plain bytes param", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function multiSend(bytes transactions)"]),
      functionName: "multiSend",
      args: ["0x0011223344"],
    });
    const call = await decodeCalldata(data);
    expect(call.params[0]!.name).toBe("transactions");
    expect(call.params[0]!.children).toBeUndefined();
  });

  test("4337: initCode unpacks factory, paymasterAndData v0.6 vs v0.7", async () => {
    const epV6 = parseAbi([
      "function handleOps((address sender, uint256 nonce, bytes initCode, bytes callData, uint256 callGasLimit, uint256 verificationGasLimit, uint256 preVerificationGas, uint256 maxFeePerGas, uint256 maxPriorityFeePerGas, bytes paymasterAndData, bytes signature)[] ops, address beneficiary)",
    ]);
    const v6 = encodeFunctionData({
      abi: epV6,
      functionName: "handleOps",
      args: [
        [
          {
            sender: ALICE,
            nonce: 0n,
            initCode: (WETH + "deadbeef".repeat(8)) as `0x${string}`,
            callData: "0x",
            callGasLimit: 1n,
            verificationGasLimit: 1n,
            preVerificationGas: 1n,
            maxFeePerGas: 1n,
            maxPriorityFeePerGas: 1n,
            paymasterAndData: (USDC + "aabb") as `0x${string}`,
            signature: "0x",
          },
        ],
        ALICE,
      ] as any,
    });
    const callV6 = await decodeCalldata(v6);
    const initCode = findParam(callV6, "initCode")!;
    expect(initCode.children!.find((c) => c.name === "factory")?.value?.toLowerCase()).toBe(WETH);
    const pmV6 = findParam(callV6, "paymasterAndData")!;
    expect(pmV6.children!.map((c) => c.name)).toEqual(["paymaster", "paymasterData"]);

    const epV7 = parseAbi([
      "function handleOps((address sender, uint256 nonce, bytes initCode, bytes callData, bytes32 accountGasLimits, uint256 preVerificationGas, bytes32 gasFees, bytes paymasterAndData, bytes signature)[] ops, address beneficiary)",
    ]);
    const makeV7 = (paymasterAndData: `0x${string}`) =>
      encodeFunctionData({
        abi: epV7,
        functionName: "handleOps",
        args: [
          [
            {
              sender: ALICE,
              nonce: 0n,
              initCode: "0x",
              callData: "0x",
              accountGasLimits: ("0x" + "01".repeat(16) + "02".repeat(16)) as `0x${string}`,
              preVerificationGas: 1n,
              gasFees: ("0x" + "03".repeat(16) + "04".repeat(16)) as `0x${string}`,
              paymasterAndData,
              signature: "0x",
            },
          ],
          ALICE,
        ] as any,
      });
    const callV7 = await decodeCalldata(makeV7((USDC + "11".repeat(16) + "22".repeat(16) + "ccdd") as `0x${string}`));
    const pmV7 = findParam(callV7, "paymasterAndData")!;
    expect(pmV7.children!.map((c) => c.name)).toContain("paymasterVerificationGasLimit");
    expect(findParam(callV7, "accountGasLimits")!.children![0]!.name).toBe("verificationGasLimit");
    expect(findParam(callV7, "gasFees")!.children![1]!.name).toBe("maxFeePerGas");

    // v0.7 with a short paymasterAndData falls back to the simple split
    const short = await decodeCalldata(makeV7(USDC as `0x${string}`));
    expect(findParam(short, "paymasterAndData")!.children!.map((c) => c.name)).toEqual([
      "paymaster",
      "paymasterData",
    ]);
  });

  test("Universal Router execute without deadline, with PERMIT2_PERMIT input", async () => {
    const permitInput = encodeAbiParameters(
      parseAbiParameters(
        "((address token, uint160 amount, uint48 expiration, uint48 nonce) details, address spender, uint256 sigDeadline) permitSingle, bytes signature",
      ),
      [{ details: { token: USDC, amount: 1n, expiration: 2, nonce: 3 }, spender: WETH, sigDeadline: 4n }, "0xabab"],
    );
    const data = encodeFunctionData({
      abi: parseAbi(["function execute(bytes commands, bytes[] inputs)"]),
      functionName: "execute",
      args: ["0x0a", [permitInput]],
    });
    const call = await decodeCalldata(data);
    expect(call.params[0]!.children![0]!.value).toBe("PERMIT2_PERMIT");
    expect(findParam(call, "signature")?.nested).toBeUndefined();
  });

  test("name-less tuple values decode positionally (openchain signature)", async () => {
    const inner = encodeAbiParameters(parseAbiParameters("(address,uint256,bytes)[]"), [
      [[USDC, 0n, transferData]],
    ]);
    const call = await decodeCalldata("0x26da7d88" + inner.slice(2));
    expect(call.functionName).toBe("execute4337Ops");
    expect(findParam(call, "arg2")?.nested?.functionName).toBe("transfer");
  });

  test("enrichment integrates through decodeCalldata options", async () => {
    const withChain = await decodeCalldata(transferData, { enrich: true, chainId: 1, target: USDC });
    expect(withChain.targetLabel).toContain("USDC");
    const defaultChain = await decodeCalldata(transferData, { enrich: true, target: USDC });
    expect(defaultChain.targetLabel).toContain("USDC");
  });
});
