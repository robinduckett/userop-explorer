import { describe, expect, test } from "vitest";
import { renderCall, toJson } from "../src/lib/format.ts";
import type { DecodedCall } from "../src/lib/types.ts";

function baseCall(overrides: Partial<DecodedCall> = {}): DecodedCall {
  return {
    selector: "0xa9059cbb",
    signature: "transfer(address to, uint256 amount)",
    functionName: "transfer",
    source: "known",
    exact: true,
    params: [],
    byteLength: 68,
    ...overrides,
  };
}

describe("renderCall", () => {
  test("colored output paints every value kind", () => {
    const call = baseCall({
      target: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
      targetLabel: "USDC",
      note: "informational",
      alternatives: ["foo(uint256)", "bar(address)"],
      params: [
        { name: "to", type: "address", value: "0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B" },
        { name: "yes", type: "bool", value: "true" },
        { name: "no", type: "bool", value: "false" },
        { name: "amount", type: "uint256", value: "5", hint: "tiny" },
        { name: "blob", type: "bytes", value: "0x" + "ab".repeat(100) },
        { name: "word", type: "word", value: "0x" + "00".repeat(32) },
        { name: "label", type: "string", value: '"hi"' },
        { name: "cmd", type: "command", value: "WRAP_ETH" },
        { name: "emptyArray", type: "tuple[]" },
        {
          name: "branchWithValue",
          type: "command",
          value: "V4_SWAP",
          hint: "branch hint",
          children: [{ name: "x", type: "uint8", value: "1" }],
        },
        {
          name: "branchHex",
          type: "bytes",
          value: "0x" + "cd".repeat(60),
          children: [{ name: "y", type: "uint8", value: "2" }],
        },
        {
          name: "plainTuple",
          type: "(uint8)",
          children: [{ name: "z", type: "uint8", value: "3" }],
        },
      ],
    });
    const lines = renderCall(call);
    const text = lines.join("\n");
    expect(text).toContain("transfer");
    expect(text).toContain("USDC");
    expect(text).toContain("ℹ informational");
    expect(text).toContain("other candidates");
    expect(text).toContain("(empty)");
    expect(text).toContain("V4_SWAP");
    expect(text).toContain("…"); // truncated long hex
  });

  test("plain output with --full keeps hex intact", () => {
    const longHex = "0x" + "ab".repeat(100);
    const call = baseCall({
      exact: false,
      target: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", // no label
      params: [{ name: "blob", type: "bytes", value: longHex }],
    });
    const lines = renderCall(call, { color: false, full: true });
    expect(lines.join("\n")).toContain(longHex);
    expect(lines.join("\n")).toContain("to 0xa0b8");
  });

  test("error call renders the error", () => {
    const call = baseCall({ signature: null, functionName: null, error: "too short", source: "raw-words" });
    expect(renderCall(call, { color: false }).join("\n")).toContain("✗ too short");
  });

  test("selector-less ABI data header", () => {
    const call = baseCall({ selector: "(none)", signature: null, functionName: null, source: "guessed" });
    expect(renderCall(call, { color: false }).join("\n")).toContain("(abi-encoded data)");
  });

  test("unknown function header", () => {
    const call = baseCall({ signature: null, functionName: null, source: "raw-words" });
    expect(renderCall(call, { color: false }).join("\n")).toContain("(unknown function)");
  });

  test("nested calls render indented", () => {
    const call = baseCall({
      params: [
        {
          name: "data",
          type: "bytes",
          value: "0xa9059cbb",
          nested: baseCall({ params: [{ name: "to", type: "address", value: "0x0000000000000000000000000000000000000000" }] }),
        },
      ],
    });
    const text = renderCall(call, { color: false }).join("\n");
    expect(text).toContain("↳ decoded:");
    expect(text.match(/transfer\(/g)?.length).toBe(2);
  });

  test("toJson round-trips", () => {
    const call = baseCall();
    expect(JSON.parse(toJson(call)).selector).toBe("0xa9059cbb");
  });
});
