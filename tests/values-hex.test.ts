import { describe, expect, test } from "vitest";
import { formatValue } from "../src/lib/values.ts";
import { byteLength, normalizeCalldata, sliceBytes, truncateHex } from "../src/lib/hex.ts";
import { knownSignatures, KNOWN_ADDRESSES } from "../src/lib/known.ts";
import { maxUint256 } from "viem";

describe("formatValue", () => {
  test("addresses are checksummed and labeled", () => {
    const known = formatValue("address", "0xca11bde05977b3631167028862be2a173976ca11");
    expect(known.value).toBe("0xcA11bde05977b3631167028862bE2a173976CA11");
    expect(known.hint).toBe("Multicall3");
    const unknown = formatValue("address", "0xab5801a7d398351b8be11c439e05c5b3259aec9b");
    expect(unknown.hint).toBeUndefined();
  });

  test("booleans and strings", () => {
    expect(formatValue("bool", true).value).toBe("true");
    expect(formatValue("string", "hi").value).toBe('"hi"');
  });

  test("integers: plain, timestamp, ×10¹⁸, max uint", () => {
    expect(formatValue("uint256", 42n)).toEqual({ value: "42" });
    expect(formatValue("uint256", maxUint256).hint).toContain("max uint256");
    expect(formatValue("uint256", 1_750_000_000n).hint).toContain("unix time");
    expect(formatValue("uint256", 1_750_000_000n, "maxFeePerGas").hint).toBeUndefined();
    expect(formatValue("uint256", 1_500_000_000_000_000_000n).hint).toContain("1.5 ×10¹⁸");
    expect(formatValue("uint256", 2_000_000_000_000_000_000n).hint).toContain("2 ×10¹⁸");
    expect(formatValue("int256", -5n).value).toBe("-5");
  });

  test("bytes: sized, dynamic, empty", () => {
    expect(formatValue("bytes32", "0x" + "11".repeat(32)).hint).toBeUndefined();
    expect(formatValue("bytes", "0xdeadbeef").hint).toBe("4 bytes");
    expect(formatValue("bytes", "0x").hint).toBeUndefined();
  });

  test("unhandled types fall through to String()", () => {
    expect(formatValue("function", "0x1234").value).toBe("0x1234");
  });
});

describe("hex utilities", () => {
  test("normalize variants", () => {
    expect(normalizeCalldata("'0xAB'")).toBe("0xab");
    expect(normalizeCalldata("ab\ncd ")).toBe("0xabcd");
  });

  test("byteLength and sliceBytes", () => {
    expect(byteLength("0xdeadbeef")).toBe(4);
    expect(sliceBytes("0xdeadbeef", 1, 3)).toBe("0xadbe");
    expect(sliceBytes("0xdeadbeef", 2)).toBe("0xbeef");
  });

  test("truncateHex", () => {
    expect(truncateHex("0x1234")).toBe("0x1234");
    const long = "0x" + "ab".repeat(60);
    const out = truncateHex(long, 40);
    expect(out.length).toBeLessThan(long.length);
    expect(out).toContain("…");
  });
});

describe("known registry", () => {
  test("selector map builds once and contains transfer", () => {
    const first = knownSignatures();
    expect(first.get("0xa9059cbb")?.[0]).toContain("transfer");
    expect(knownSignatures()).toBe(first); // memoized
    expect(KNOWN_ADDRESSES["0x0000000000000000000000000000000000000000"]).toBe("zero address");
  });
});
