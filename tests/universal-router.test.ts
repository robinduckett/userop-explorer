import { describe, expect, test } from "vitest";
import { encodeAbiParameters, parseAbiParameters } from "viem";
import {
  decodeUniversalRouterCommands,
  describeV3Path,
  describeV4Actions,
  isUniversalRouterExecute,
} from "../src/lib/universal-router.ts";
import { USDC, WETH } from "./mock-net.ts";

const V3_PATH = ("0x" + WETH.slice(2) + "0001f4" + USDC.slice(2)) as `0x${string}`;

describe("describeV3Path", () => {
  test("two-hop path", () => {
    const out = describeV3Path(V3_PATH);
    expect(out).toContain("–0.05%→");
  });
  test("rejects short or misaligned paths", () => {
    expect(describeV3Path("0x1234")).toBeUndefined();
    expect(describeV3Path(("0x" + "ab".repeat(44)) as `0x${string}`)).toBeUndefined();
  });
});

describe("describeV4Actions", () => {
  test("names known actions", () => {
    expect(describeV4Actions("0x070b0e")).toBe("SWAP_EXACT_IN · SETTLE · TAKE");
  });
  test("unknown ids get a placeholder", () => {
    expect(describeV4Actions("0x3f")).toContain("UNKNOWN_0x3f");
  });
  test("empty or oversized input is skipped", () => {
    expect(describeV4Actions("0x")).toBeUndefined();
    expect(describeV4Actions(("0x" + "07".repeat(33)) as `0x${string}`)).toBeUndefined();
  });
});

describe("isUniversalRouterExecute", () => {
  const commands = { name: "commands", type: "bytes" };
  const inputs = { name: "inputs", type: "bytes[]" };
  test("matches the execute shape only", () => {
    expect(isUniversalRouterExecute("execute", [commands, inputs])).toBe(true);
    expect(isUniversalRouterExecute("multicall", [commands, inputs])).toBe(false);
    expect(isUniversalRouterExecute("execute", [commands])).toBe(false);
    expect(isUniversalRouterExecute("execute", [inputs, commands])).toBe(false);
    expect(isUniversalRouterExecute(null, [commands, inputs])).toBe(false);
  });
});

describe("decodeUniversalRouterCommands", () => {
  test("V3 swap input decodes with a path hint", () => {
    const input = encodeAbiParameters(parseAbiParameters("address, uint256, uint256, bytes, bool"), [
      USDC,
      10n ** 18n,
      0n,
      V3_PATH,
      true,
    ]);
    const [node] = decodeUniversalRouterCommands("0x00", [input]);
    expect(node!.value).toBe("V3_SWAP_EXACT_IN");
    expect(node!.children!.find((c) => c.name === "path")?.hint).toContain("–0.05%→");
  });

  test("allow-revert flag is surfaced", () => {
    const input = encodeAbiParameters(parseAbiParameters("address, address, uint256"), [USDC, WETH, 1n]);
    const [node] = decodeUniversalRouterCommands("0x84", [input]); // SWEEP | 0x80
    expect(node!.value).toBe("SWEEP (allow revert)");
  });

  test("unknown command ids and missing inputs", () => {
    const [unknown] = decodeUniversalRouterCommands("0x3f", []);
    expect(unknown!.value).toContain("UNKNOWN_COMMAND_0x3f");
    expect(unknown!.children).toBeUndefined();
  });

  test("commands without a param spec keep raw input", () => {
    const [node] = decodeUniversalRouterCommands("0x11", ["0xdeadbeef"]); // V3_POSITION_MANAGER_PERMIT
    expect(node!.children).toEqual([{ name: "input", type: "bytes", value: "0xdeadbeef" }]);
    const [empty] = decodeUniversalRouterCommands("0x11", ["0x"]);
    expect(empty!.children).toBeUndefined();
  });

  test("garbage input for a specced command falls back to raw", () => {
    const [node] = decodeUniversalRouterCommands("0x00", ["0x1234"]);
    expect(node!.children).toEqual([{ name: "input", type: "bytes", value: "0x1234" }]);
  });

  test("PERMIT2_PERMIT decodes its nested named tuple", () => {
    const permitSingle = {
      details: { token: USDC as `0x${string}`, amount: 1n, expiration: 2, nonce: 3 },
      spender: WETH as `0x${string}`,
      sigDeadline: 4n,
    };
    const input = encodeAbiParameters(
      parseAbiParameters(
        "((address token, uint160 amount, uint48 expiration, uint48 nonce) details, address spender, uint256 sigDeadline) permitSingle, bytes signature",
      ),
      [permitSingle, "0xababab"],
    );
    const [node] = decodeUniversalRouterCommands("0x0a", [input]);
    expect(node!.value).toBe("PERMIT2_PERMIT");
    const single = node!.children!.find((c) => c.name === "permitSingle")!;
    const details = single.children!.find((c) => c.name === "details")!;
    expect(details.children!.find((c) => c.name === "token")?.value?.toLowerCase()).toBe(USDC);
  });

  test("PERMIT2_TRANSFER_FROM_BATCH decodes tuple arrays", () => {
    const input = encodeAbiParameters(
      parseAbiParameters("(address from, address to, uint160 amount, address token)[] batch"),
      [[{ from: USDC, to: WETH, amount: 5n, token: USDC }]],
    );
    const [node] = decodeUniversalRouterCommands("0x0d", [input]);
    const batch = node!.children!.find((c) => c.name === "batch")!;
    expect(batch.children).toHaveLength(1);
    expect(batch.children![0]!.children!.find((c) => c.name === "amount")?.value).toBe("5");
  });

  test("EXECUTE_SUB_PLAN recurses into the nested plan", () => {
    const wrapInput = encodeAbiParameters(parseAbiParameters("address, uint256"), [USDC, 1n]);
    const subPlan = encodeAbiParameters(parseAbiParameters("bytes commands, bytes[] inputs"), [
      "0x0b",
      [wrapInput],
    ]);
    const [node] = decodeUniversalRouterCommands("0x21", [subPlan]);
    expect(node!.value).toBe("EXECUTE_SUB_PLAN");
    const sub = node!.children![0]!;
    expect(sub.name).toBe("subplan");
    expect(sub.children![0]!.value).toBe("WRAP_ETH");
  });
});
