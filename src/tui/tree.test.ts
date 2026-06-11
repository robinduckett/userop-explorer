import { describe, expect, test } from "bun:test";
import { encodeFunctionData, parseAbi } from "viem";
import { decodeCalldata } from "../lib/decode.ts";
import { collectCollapsibleIds, flattenCall, rowText } from "./tree.ts";

const ALICE = "0x00000000000000000000000000000000000a11ce";

async function sampleCall() {
  const inner = encodeFunctionData({
    abi: parseAbi(["function transfer(address to, uint256 amount)"]),
    functionName: "transfer",
    args: [ALICE, 1n],
  });
  const data = encodeFunctionData({
    abi: parseAbi([
      "function aggregate3((address target, bool allowFailure, bytes callData)[] calls)",
    ]),
    functionName: "aggregate3",
    args: [[{ target: ALICE, allowFailure: false, callData: inner }]],
  });
  return decodeCalldata(data);
}

describe("tree flatten", () => {
  test("expanded tree includes nested call rows", async () => {
    const call = await sampleCall();
    const rows = flattenCall(call, new Set());
    const text = rows.map(rowText).join("\n");
    expect(text).toContain("aggregate3");
    expect(text).toContain("transfer");
    expect(text).toContain("allowFailure");
    // rows have stable unique ids
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });

  test("collapsing a node hides its descendants and shows a summary", async () => {
    const call = await sampleCall();
    const all = flattenCall(call, new Set());
    const callsRow = all.find((r) => rowText(r).includes("calls") && r.marker !== "leaf")!;
    expect(callsRow).toBeDefined();
    const rows = flattenCall(call, new Set([callsRow.id]));
    const text = rows.map(rowText).join("\n");
    expect(text).toContain("aggregate3");
    expect(text).not.toContain("transfer(");
    expect(text).toContain("… 1 item");
    expect(rows.length).toBeLessThan(all.length);
  });

  test("collapse-all ids cover every collapsible row", async () => {
    const call = await sampleCall();
    const ids = collectCollapsibleIds(call);
    expect(ids.length).toBeGreaterThan(0);
    const rows = flattenCall(call, new Set(ids));
    for (const row of rows) {
      expect(row.marker === "expanded").toBe(false);
    }
  });

  test("nested rows know their collapsible parent", async () => {
    const call = await sampleCall();
    const rows = flattenCall(call, new Set());
    const transferHeader = rows.find((r) => rowText(r).includes("transfer("))!;
    expect(transferHeader.parentId).toBeDefined();
    const parent = rows.find((r) => r.id === transferHeader.parentId)!;
    expect(parent.marker).toBe("expanded");
  });
});
