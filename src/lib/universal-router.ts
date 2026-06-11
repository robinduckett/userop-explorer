import { decodeAbiParameters, parseAbiParameters } from "viem";
import { sliceBytes, byteLength } from "./hex.ts";
import { formatValue } from "./values.ts";
import type { ParamNode } from "./types.ts";

/**
 * Uniswap Universal Router command table (current deployments).
 * Each command byte in `commands` pairs with one `bytes` entry in `inputs`.
 * Bit 0x80 = "allow revert"; command id is the low 6 bits.
 */
const COMMANDS: Record<number, { name: string; params?: string }> = {
  0x00: { name: "V3_SWAP_EXACT_IN", params: "address recipient, uint256 amountIn, uint256 amountOutMin, bytes path, bool payerIsUser" },
  0x01: { name: "V3_SWAP_EXACT_OUT", params: "address recipient, uint256 amountOut, uint256 amountInMax, bytes path, bool payerIsUser" },
  0x02: { name: "PERMIT2_TRANSFER_FROM", params: "address token, address recipient, uint160 amount" },
  0x03: { name: "PERMIT2_PERMIT_BATCH" }, // complex nested sig; shown raw
  0x04: { name: "SWEEP", params: "address token, address recipient, uint256 amountMin" },
  0x05: { name: "TRANSFER", params: "address token, address recipient, uint256 value" },
  0x06: { name: "PAY_PORTION", params: "address token, address recipient, uint256 bips" },
  0x08: { name: "V2_SWAP_EXACT_IN", params: "address recipient, uint256 amountIn, uint256 amountOutMin, address[] path, bool payerIsUser" },
  0x09: { name: "V2_SWAP_EXACT_OUT", params: "address recipient, uint256 amountOut, uint256 amountInMax, address[] path, bool payerIsUser" },
  0x0a: { name: "PERMIT2_PERMIT", params: "((address token, uint160 amount, uint48 expiration, uint48 nonce) details, address spender, uint256 sigDeadline) permitSingle, bytes signature" },
  0x0b: { name: "WRAP_ETH", params: "address recipient, uint256 amount" },
  0x0c: { name: "UNWRAP_WETH", params: "address recipient, uint256 amountMin" },
  0x0d: { name: "PERMIT2_TRANSFER_FROM_BATCH", params: "(address from, address to, uint160 amount, address token)[] batch" },
  0x0e: { name: "BALANCE_CHECK_ERC20", params: "address owner, address token, uint256 minBalance" },
  0x10: { name: "V4_SWAP", params: "bytes actions, bytes[] params" },
  0x11: { name: "V3_POSITION_MANAGER_PERMIT" },
  0x12: { name: "V3_POSITION_MANAGER_CALL" },
  0x13: { name: "V4_INITIALIZE_POOL" },
  0x14: { name: "V4_POSITION_MANAGER_CALL" },
  0x21: { name: "EXECUTE_SUB_PLAN", params: "bytes commands, bytes[] inputs" },
};

/** Uniswap V4 periphery action ids (Actions.sol). */
const V4_ACTIONS: Record<number, string> = {
  0x00: "INCREASE_LIQUIDITY", 0x01: "DECREASE_LIQUIDITY", 0x02: "MINT_POSITION",
  0x03: "BURN_POSITION", 0x04: "INCREASE_LIQUIDITY_FROM_DELTAS", 0x05: "MINT_POSITION_FROM_DELTAS",
  0x06: "SWAP_EXACT_IN_SINGLE", 0x07: "SWAP_EXACT_IN", 0x08: "SWAP_EXACT_OUT_SINGLE",
  0x09: "SWAP_EXACT_OUT", 0x0a: "DONATE", 0x0b: "SETTLE", 0x0c: "SETTLE_ALL",
  0x0d: "SETTLE_PAIR", 0x0e: "TAKE", 0x0f: "TAKE_ALL", 0x10: "TAKE_PORTION",
  0x11: "TAKE_PAIR", 0x12: "CLOSE_CURRENCY", 0x13: "CLEAR_OR_TAKE", 0x14: "SWEEP",
  0x15: "WRAP", 0x16: "UNWRAP", 0x17: "MINT_6909", 0x18: "BURN_6909",
  0x19: "UNWIND_WITH_FALLBACK", 0x1a: "SUBSCRIBE", 0x1b: "UNSUBSCRIBE",
};

/** Name the packed V4 action bytes, e.g. 0x070b0e → SWAP_EXACT_IN · SETTLE · TAKE. */
export function describeV4Actions(actions: `0x${string}`): string | undefined {
  const len = byteLength(actions);
  if (len === 0 || len > 32) return undefined;
  const names: string[] = [];
  for (let i = 0; i < len; i++) {
    const id = parseInt(actions.slice(2 + i * 2, 4 + i * 2), 16);
    names.push(V4_ACTIONS[id] ?? `UNKNOWN_0x${id.toString(16).padStart(2, "0")}`);
  }
  return names.join(" · ");
}

/** Decode a packed Uniswap V3 path (token, fee, token, fee, token…). */
export function describeV3Path(path: `0x${string}`): string | undefined {
  const len = byteLength(path);
  if (len < 43 || (len - 20) % 23 !== 0) return undefined;
  const parts: string[] = [];
  let offset = 0;
  parts.push(sliceBytes(path, 0, 20));
  offset = 20;
  while (offset + 23 <= len) {
    const fee = parseInt(sliceBytes(path, offset, offset + 3).slice(2), 16);
    const token = sliceBytes(path, offset + 3, offset + 23);
    parts.push(`–${fee / 10_000}%→ ${token}`);
    offset += 23;
  }
  return parts.join(" ");
}

/** Whether a decoded call looks like Universal Router `execute(commands, inputs…)`. */
export function isUniversalRouterExecute(functionName: string | null, params: ParamNode[]): boolean {
  return (
    functionName === "execute" &&
    params.length >= 2 &&
    params[0]!.type === "bytes" &&
    params[1]!.type === "bytes[]"
  );
}

/**
 * Replace the raw commands/inputs params of Universal Router `execute` with
 * a per-command breakdown. Returns nodes for the command list.
 */
export function decodeUniversalRouterCommands(
  commands: `0x${string}`,
  inputs: readonly `0x${string}`[],
): ParamNode[] {
  const nodes: ParamNode[] = [];
  const count = byteLength(commands);
  for (let i = 0; i < count; i++) {
    const byte = parseInt(commands.slice(2 + i * 2, 4 + i * 2), 16);
    const id = byte & 0x3f;
    const allowRevert = (byte & 0x80) !== 0;
    const spec = COMMANDS[id];
    const input = inputs[i] ?? "0x";
    const label = spec?.name ?? `UNKNOWN_COMMAND_0x${id.toString(16).padStart(2, "0")}`;
    const node: ParamNode = {
      name: `[${i}]`,
      type: "command",
      value: label + (allowRevert ? " (allow revert)" : ""),
    };

    if (spec?.params) {
      try {
        const abiParams = parseAbiParameters(spec.params);
        const values = decodeAbiParameters(abiParams, input);
        if (label === "EXECUTE_SUB_PLAN") {
          // sub-plans contain a full nested command list
          node.children = [
            {
              name: "subplan",
              type: "command[]",
              children: decodeUniversalRouterCommands(values[0] as `0x${string}`, values[1] as `0x${string}`[]),
            },
          ];
        } else {
          node.children = abiParams.map((p, j) => commandParamNode(p as any, values[j], label));
        }
      } catch {
        node.children = [{ name: "input", type: "bytes", value: input }];
      }
    } else if (input !== "0x") {
      node.children = [{ name: "input", type: "bytes", value: input }];
    }
    nodes.push(node);
  }
  return nodes;
}

/** Display node for one decoded command input, recursing into composites. */
function commandParamNode(
  param: { name?: string; type: string; components?: readonly any[] },
  value: unknown,
  commandName: string,
): ParamNode {
  /* v8 ignore next -- every parameter in the command table is named */
  const name = param.name ?? "arg";
  if (param.type.endsWith("[]") && Array.isArray(value)) {
    const inner = param.type.slice(0, -2);
    return {
      name,
      type: param.type,
      children: value.map((v, i) =>
        commandParamNode({ name: `[${i}]`, type: inner, components: param.components }, v, commandName),
      ),
    };
  }
  if (param.components && typeof value === "object" && value !== null) {
    /* v8 ignore next -- every tuple in the command table has named components, so viem yields objects */
    const vals = Array.isArray(value) ? value : param.components.map((c: any) => (value as any)[c.name]);
    return {
      name,
      type: "tuple",
      children: param.components.map((c: any, i: number) => commandParamNode(c, vals[i], commandName)),
    };
  }
  const formatted = formatValue(param.type, value, name);
  // pretty-print packed V3 swap paths
  if (param.type === "bytes" && name === "path" && commandName.startsWith("V3_")) {
    const described = describeV3Path(value as `0x${string}`);
    if (described) formatted.hint = described;
  }
  // name packed V4 action bytes
  if (param.type === "bytes" && name === "actions" && commandName === "V4_SWAP") {
    const described = describeV4Actions(value as `0x${string}`);
    if (described) formatted.hint = described;
  }
  return { name, type: param.type, ...formatted };
}
