import {
  decodeAbiParameters,
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  parseAbiItem,
  parseAbiParameters,
  toFunctionSelector,
  type Abi,
  type AbiFunction,
  type AbiParameter,
} from "viem";
import { formatAbiItem } from "viem/utils";
import { guessAbiEncodedData, guessFragment } from "@openchainxyz/abi-guesser";
import { enrichCall } from "./enrich.ts";
import { byteLength, normalizeCalldata, sliceBytes } from "./hex.ts";
import { lookupSelector } from "./lookup.ts";
import { formatValue } from "./values.ts";
import {
  decodeUniversalRouterCommands,
  isUniversalRouterExecute,
} from "./universal-router.ts";
import type { DecodedCall, ParamNode, SignatureSource } from "./types.ts";

export interface DecodeOptions {
  /** Verified ABI (from Sourcify/Etherscan) to try before the signature DBs. */
  abi?: Abi;
  maxDepth?: number;
  /** Resolve token metadata + USD values (network: chain RPC + relay.link). */
  enrich?: boolean;
  /** Chain for enrichment lookups (default 1 / mainnet). */
  chainId?: number;
  /** Contract the calldata is sent to, when known — enables token context. */
  target?: string;
}

const MAX_CANDIDATES_TRIED = 16;
const DEFAULT_MAX_DEPTH = 5;
const SOURCE_RANK: Record<string, number> = {
  verified: 400,
  known: 300,
  openchain: 200,
  "4byte": 100,
};

/**
 * Decode arbitrary calldata into a tree, descending into nested calldata
 * (multicalls, Safe transactions, ERC-4337 user operations, routers…).
 * Throws CalldataInputError for malformed input; every other failure is
 * reported inside the returned DecodedCall.
 */
export async function decodeCalldata(input: string, opts: DecodeOptions = {}): Promise<DecodedCall> {
  const hex = normalizeCalldata(input);
  const call = await decodeHex(hex, opts, 0);
  if (opts.enrich) {
    // enrichment is strictly best-effort; the catch is a safety net
    /* v8 ignore next -- @preserve */
    await enrichCall(call, { chainId: opts.chainId ?? 1, target: opts.target }).catch(() => {});
  }
  return call;
}

/** Core decode pipeline for normalized hex — see decodeCalldata for the steps. */
async function decodeHex(hex: `0x${string}`, opts: DecodeOptions, depth: number): Promise<DecodedCall> {
  const len = byteLength(hex);

  if (len < 4) {
    return {
      selector: hex,
      signature: null,
      functionName: null,
      source: "raw-words",
      exact: false,
      params: rawWordNodes(hex),
      byteLength: len,
      error: `Calldata is only ${len} byte(s) — shorter than a 4-byte function selector`,
    };
  }

  const selector = hex.slice(0, 10) as `0x${string}`;
  const argsData = ("0x" + hex.slice(10)) as `0x${string}`;

  // 1. collect candidate signatures: verified ABI → bundled → public DBs
  const trials: { item: AbiFunction; signature: string; source: SignatureSource }[] = [];
  for (const item of abiItemsForSelector(opts.abi, selector)) {
    trials.push({ item, signature: displaySignature(item), source: "verified" });
  }
  const { candidates, offline } = await lookupSelector(selector);
  for (const c of candidates.slice(0, MAX_CANDIDATES_TRIED)) {
    const item = safeParseItem(c.signature);
    if (item) trials.push({ item, signature: c.signature, source: c.source });
  }

  // 2. try to decode against each candidate, keep the best-scoring one
  let best: {
    item: AbiFunction;
    signature: string;
    source: SignatureSource;
    args: readonly unknown[];
    exact: boolean;
    score: number;
  } | null = null;
  const alternatives: string[] = [];
  for (const trial of trials) {
    let args: readonly unknown[];
    try {
      const decoded = decodeFunctionData({ abi: [trial.item], data: hex });
      args = decoded.args ?? [];
    } catch {
      continue;
    }
    const exact = reencode(trial.item, args) === hex;
    const score = (exact ? 1000 : 0) + SOURCE_RANK[trial.source]!;
    if (!best || score > best.score) {
      if (best) alternatives.push(best.signature);
      best = { ...trial, args, exact, score };
    } else {
      alternatives.push(trial.signature);
    }
  }

  if (best) {
    let params = await buildNodes(best.item.inputs, best.args, opts, depth);
    params = await specializeCall(best.item, best.args, params, opts, depth);
    // surface data the signature didn't consume (suffix tags, appended junk) —
    // silently hiding it would misrepresent what this calldata does
    if (!best.exact) {
      const re = reencode(best.item, best.args);
      if (re && hex.startsWith(re) && hex.length > re.length) {
        const trailingBytes = (hex.length - re.length) / 2;
        params.push({
          name: "(trailing data)",
          type: `${trailingBytes} bytes`,
          value: ("0x" + hex.slice(re.length)) as string,
          hint: "appended after the ABI-encoded arguments — not part of this call",
        });
      }
    }
    return {
      selector,
      signature: best.signature,
      functionName: best.item.name,
      source: best.source,
      exact: best.exact,
      params,
      alternatives: dedupe(alternatives).slice(0, 5),
      byteLength: len,
      note: offline ? "Signature databases unreachable — decoded from bundled signatures only" : undefined,
    };
  }

  // 3. nothing matched — try shape-guessing the ABI from the raw words
  const guessed = tryGuessCalldata(hex, selector);
  if (guessed) {
    const params = await buildNodes(guessed.inputs, guessed.args, opts, depth);
    return {
      selector,
      signature: guessed.signature,
      functionName: null,
      source: "guessed",
      exact: false,
      params,
      byteLength: len,
      note:
        (offline ? "Signature databases unreachable. " : "") +
        "No known signature — parameter types were inferred from the data layout",
    };
  }

  // 4. maybe it's ABI-encoded data with no selector at all
  if (len % 32 === 0 && len >= 64) {
    const raw = tryGuessRawBlob(hex);
    /* v8 ignore else -- @preserve: the guesser succeeds on any word-aligned payload */
    if (raw) {
      const params = await buildNodes(raw.inputs, raw.args, opts, depth);
      return {
        selector: "(none)",
        signature: null,
        functionName: null,
        source: "guessed",
        exact: false,
        params,
        byteLength: len,
        note: "Interpreted as ABI-encoded data without a function selector (types inferred)",
      };
    }
  }

  // 5. raw 32-byte word dump
  return {
    selector,
    signature: null,
    functionName: null,
    source: "raw-words",
    exact: false,
    params: rawWordNodes(argsData),
    byteLength: len,
    note: offline
      ? "Signature databases unreachable and selector unknown — showing raw words"
      : "Unknown selector and undecodable layout — showing raw words",
  };
}

// ── candidate helpers ────────────────────────────────────────────────────────

/** Pick the functions in a verified ABI whose selector matches. */
function abiItemsForSelector(abi: Abi | undefined, selector: string): AbiFunction[] {
  if (!abi) return [];
  const out: AbiFunction[] = [];
  for (const item of abi) {
    if (item.type !== "function") continue;
    try {
      if (toFunctionSelector(item as AbiFunction) === selector) out.push(item as AbiFunction);
    } catch {
      /* skip malformed entries */
    }
  }
  return out;
}

/** Parse a human-readable signature, returning null instead of throwing on junk. */
function safeParseItem(signature: string): AbiFunction | null {
  try {
    // the forced `function ` prefix means a successful parse is always a function
    return parseAbiItem(`function ${signature.replace(/^function\s+/, "")}`) as AbiFunction;
  } catch {
    return null;
  }
}

/** Human-readable signature (with param names) for display. */
function displaySignature(item: AbiFunction): string {
  try {
    return formatAbiItem(item, { includeName: true }).replace(/^function\s+/, "");
    /* v8 ignore start -- @preserve: only reachable with a malformed verified-ABI item */
  } catch {
    return item.name;
  }
  /* v8 ignore stop -- @preserve */
}

/** Re-encode decoded args canonically; null when the args can't round-trip. */
function reencode(item: AbiFunction, args: readonly unknown[]): string | null {
  try {
    return encodeFunctionData({ abi: [item], functionName: item.name, args: args as any }).toLowerCase();
    /* v8 ignore start -- @preserve: values produced by decodeFunctionData always re-encode */
  } catch {
    return null;
  }
  /* v8 ignore stop -- @preserve */
}

/** Order-preserving de-duplication. */
function dedupe(list: string[]): string[] {
  return [...new Set(list)];
}

// ── guessing (abi-guesser) ───────────────────────────────────────────────────

/**
 * abi-guesser emits `()` for tuples it saw only as empty arrays — viem can't
 * parse that. Any element type decodes an empty array identically, so
 * substitute a placeholder.
 */
function sanitizeGuessedType(type: string): string {
  return type.replace(/\(\)/g, "(uint256)");
}

/** Infer parameter types for selector-prefixed calldata via abi-guesser. */
function tryGuessCalldata(
  hex: `0x${string}`,
  selector: string,
): { signature: string; inputs: readonly AbiParameter[]; args: readonly unknown[] } | null {
  try {
    const fragment = guessFragment(hex);
    if (!fragment) return null;
    const types = fragment.inputs.map((p: any) => sanitizeGuessedType(p.format()));
    if (types.length === 0) return null;
    const inputs = parseAbiParameters(types.join(", "));
    const args = decodeAbiParameters(inputs, ("0x" + hex.slice(10)) as `0x${string}`);
    return { signature: `unknown_${selector.slice(2)}(${types.join(",")})`, inputs, args };
    /* v8 ignore start -- @preserve: abi-guesser throws on misaligned data before viem can */
  } catch {
    return null;
  }
  /* v8 ignore stop -- @preserve */
}

/** Infer parameter types for selector-less ABI-encoded data via abi-guesser. */
function tryGuessRawBlob(
  hex: `0x${string}`,
): { inputs: readonly AbiParameter[]; args: readonly unknown[] } | null {
  try {
    const paramTypes = guessAbiEncodedData(hex);
    /* v8 ignore next -- @preserve: guessAbiEncodedData yields at least one type for word-aligned input */
    if (!paramTypes || paramTypes.length === 0) return null;
    const types = paramTypes.map((p: any) => sanitizeGuessedType(p.format()));
    const inputs = parseAbiParameters(types.join(", "));
    const args = decodeAbiParameters(inputs, hex);
    return { inputs, args };
    /* v8 ignore start -- @preserve: defensive against abi-guesser/viem disagreements */
  } catch {
    return null;
  }
  /* v8 ignore stop -- @preserve */
}

// ── parameter tree construction ──────────────────────────────────────────────

/** Build display nodes for a list of sibling parameters. */
async function buildNodes(
  inputs: readonly AbiParameter[],
  values: readonly unknown[],
  opts: DecodeOptions,
  depth: number,
  context: NodeContext = {},
): Promise<ParamNode[]> {
  const siblings = new Set(inputs.map((i) => i.name ?? ""));
  const ctx: NodeContext = { ...context, v07UserOp: siblings.has("accountGasLimits") };
  return Promise.all(
    inputs.map((input, i) => buildNode(input, values[i], `arg${i}`, opts, depth, ctx)),
  );
}

interface NodeContext {
  v07UserOp?: boolean;
}

/** Build the display node for one decoded parameter, recursing into composites. */
async function buildNode(
  input: AbiParameter,
  value: unknown,
  fallbackName: string,
  opts: DecodeOptions,
  depth: number,
  ctx: NodeContext,
): Promise<ParamNode> {
  const name = input.name || fallbackName;
  const type = input.type;

  // matches both dynamic `T[]` and fixed-size `T[n]`
  const arrayMatch = type.match(/^(.*)\[(\d*)\]$/);
  if (arrayMatch && Array.isArray(value)) {
    const innerType = arrayMatch[1]!;
    // elements are labeled [i], not the parent param name
    const innerInput = { ...input, type: innerType, name: "" } as AbiParameter;
    const children = await Promise.all(
      value.map((v, i) => buildNode(innerInput, v, `[${i}]`, opts, depth, ctx)),
    );
    return { name, type, children };
  }

  if (type === "tuple" && "components" in input && input.components) {
    const components = input.components as readonly AbiParameter[];
    // viem returns objects only when every component is named
    const vals = Array.isArray(value)
      ? value
      : components.map((c) => (value as Record<string, unknown>)[c.name as string]);
    const children = await buildNodes(components, vals, opts, depth, ctx);
    return { name, type: tupleTypeLabel(components), children };
  }

  // 4337 packed fields get a structured breakdown
  const special = await specialBytesNode(name, type, value, opts, depth, ctx);
  if (special) return special;

  const formatted = formatValue(type, value, name);
  const node: ParamNode = { name, type, ...formatted };

  // descend into dynamic bytes that look like nested calldata, or failing
  // that, like selectorless ABI-encoded data (structs passed as bytes)
  if (type === "bytes" && typeof value === "string") {
    const hex = value as `0x${string}`;
    node.nested = (await tryNestedCall(hex, opts, depth)) ?? (await tryNestedRawBlob(hex, opts, depth));
  }
  return node;
}

/** Compact tuple type label, e.g. `(address,uint256)`. */
function tupleTypeLabel(components: readonly AbiParameter[]): string {
  return `(${components.map((c) => c.type).join(",")})`;
}

/** Attempt to decode a bytes value as a nested call, with anti-spam guards. */
async function tryNestedCall(
  hex: `0x${string}`,
  opts: DecodeOptions,
  depth: number,
): Promise<DecodedCall | undefined> {
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
  const len = byteLength(hex);
  if (depth >= maxDepth || len < 4) return undefined;
  // decodeHex only errors for len < 4, which is guarded above
  const call = await decodeHex(hex, opts, depth + 1);
  if (call.source === "raw-words") return undefined;
  // canonical ABI calldata is a selector + whole 32-byte words. Misaligned
  // payloads are usually packed data (routing tables, signatures…) that can
  // spam-match a DB signature — but real calls with trailing attribution
  // suffixes also exist, so trust only curated/verified signatures there.
  if ((len - 4) % 32 !== 0 && call.source !== "known" && call.source !== "verified") {
    return undefined;
  }
  return call;
}

/**
 * Decode bytes that hold ABI-encoded data *without* a selector (structs
 * passed as opaque bytes, e.g. MetaMask delegations, ERC-7821 executionData).
 * Only attaches when the inferred shape is structurally interesting — a flat
 * run of words (hashes, packed ints) stays a plain leaf.
 */
async function tryNestedRawBlob(
  hex: `0x${string}`,
  opts: DecodeOptions,
  depth: number,
): Promise<DecodedCall | undefined> {
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
  const len = byteLength(hex);
  if (depth >= maxDepth || len < 64 || len % 32 !== 0) return undefined;
  const raw = tryGuessRawBlob(hex);
  /* v8 ignore next -- @preserve: the guesser succeeds on any word-aligned payload */
  if (!raw) return undefined;
  const startsWithOffset = hex.slice(2, 66) === "0000000000000000000000000000000000000000000000000000000000000020";
  const hasStructure = raw.inputs.some(
    (i) => i.type.includes("[") || i.type === "bytes" || i.type === "string" || i.type.startsWith("tuple"),
  );
  if (!startsWithOffset && !hasStructure) return undefined;
  const params = await buildNodes(raw.inputs, raw.args, opts, depth + 1);
  return {
    selector: "(none)",
    signature: null,
    functionName: null,
    source: "guessed",
    exact: false,
    params,
    byteLength: len,
    note: "ABI-encoded data without a function selector (types inferred)",
  };
}

// ── special-cases ────────────────────────────────────────────────────────────

/** ERC-4337 packed fields: initCode, paymasterAndData, accountGasLimits, gasFees. */
async function specialBytesNode(
  name: string,
  type: string,
  value: unknown,
  opts: DecodeOptions,
  depth: number,
  ctx: NodeContext,
): Promise<ParamNode | undefined> {
  if (typeof value !== "string") return undefined;
  const hex = value as `0x${string}`;
  const len = byteLength(hex);

  if (type === "bytes" && name === "initCode" && len >= 20) {
    const factory = getAddress(sliceBytes(hex, 0, 20));
    const factoryData = sliceBytes(hex, 20);
    const dataNode: ParamNode = {
      name: "factoryData",
      type: "bytes",
      value: factoryData,
      nested: await tryNestedCall(factoryData, opts, depth),
    };
    return {
      name,
      type: "bytes (packed)",
      value: hex,
      children: [{ name: "factory", type: "address", ...formatValue("address", factory) }, dataNode],
    };
  }

  if (type === "bytes" && name === "paymasterAndData" && len >= 20) {
    const children: ParamNode[] = [
      { name: "paymaster", type: "address", ...formatValue("address", sliceBytes(hex, 0, 20)) },
    ];
    if (ctx.v07UserOp && len >= 52) {
      children.push(
        { name: "paymasterVerificationGasLimit", type: "uint128", ...formatValue("uint128", BigInt(sliceBytes(hex, 20, 36)), "paymasterVerificationGasLimit") },
        { name: "paymasterPostOpGasLimit", type: "uint128", ...formatValue("uint128", BigInt(sliceBytes(hex, 36, 52)), "paymasterPostOpGasLimit") },
        { name: "paymasterData", type: "bytes", value: sliceBytes(hex, 52) },
      );
    } else {
      children.push({ name: "paymasterData", type: "bytes", value: sliceBytes(hex, 20) });
    }
    return { name, type: "bytes (packed)", value: hex, children };
  }

  if (type === "bytes32" && (name === "accountGasLimits" || name === "gasFees") && len === 32) {
    const hi = BigInt(sliceBytes(hex, 0, 16));
    const lo = BigInt(sliceBytes(hex, 16, 32));
    const [hiName, loName] =
      name === "accountGasLimits"
        ? ["verificationGasLimit", "callGasLimit"]
        : ["maxPriorityFeePerGas", "maxFeePerGas"];
    return {
      name,
      type: "bytes32 (packed)",
      value: hex,
      children: [
        { name: hiName!, type: "uint128", ...formatValue("uint128", hi, hiName) },
        { name: loName!, type: "uint128", ...formatValue("uint128", lo, loName) },
      ],
    };
  }

  return undefined;
}

/** Post-process whole calls: Universal Router plans, Safe multiSend batches. */
async function specializeCall(
  item: AbiFunction,
  args: readonly unknown[],
  params: ParamNode[],
  opts: DecodeOptions,
  depth: number,
): Promise<ParamNode[]> {
  if (isUniversalRouterExecute(item.name, params)) {
    const commands = args[0] as `0x${string}`;
    const inputs = args[1] as readonly `0x${string}`[];
    const commandNodes = decodeUniversalRouterCommands(commands, inputs);
    // recursively decode any nested calldata the command decoder surfaced
    await deepDecodeBytes(commandNodes, opts, depth);
    const rest = params.slice(2); // e.g. deadline
    return [
      { name: "commands", type: "bytes", value: commands, children: commandNodes },
      ...rest,
    ];
  }

  if (item.name === "multiSend" && params.length === 1 && params[0]!.type === "bytes") {
    const packed = args[0] as `0x${string}`;
    const txs = await decodeMultiSendBytes(packed, opts, depth);
    if (txs.length > 0) return [{ name: "transactions", type: "bytes (packed)", children: txs }];
  }

  return params;
}

/** Safe MultiSend packed encoding: operation(1) ‖ to(20) ‖ value(32) ‖ dataLength(32) ‖ data. */
async function decodeMultiSendBytes(
  hex: `0x${string}`,
  opts: DecodeOptions,
  depth: number,
): Promise<ParamNode[]> {
  const nodes: ParamNode[] = [];
  const len = byteLength(hex);
  let off = 0;
  let i = 0;
  while (off + 85 <= len) {
    const operation = parseInt(hex.slice(2 + off * 2, 4 + off * 2), 16);
    const to = sliceBytes(hex, off + 1, off + 21);
    const value = BigInt(sliceBytes(hex, off + 21, off + 53));
    const dataLen = Number(BigInt(sliceBytes(hex, off + 53, off + 85)));
    if (off + 85 + dataLen > len) break; // malformed — bail out, keep what we have
    const data = dataLen > 0 ? sliceBytes(hex, off + 85, off + 85 + dataLen) : ("0x" as `0x${string}`);
    const dataNode: ParamNode = { name: "data", type: "bytes", ...formatValue("bytes", data) };
    if (dataLen >= 4) dataNode.nested = await tryNestedCall(data, opts, depth);
    nodes.push({
      name: `tx[${i}]`,
      type: operation === 1 ? "delegatecall" : "call",
      children: [
        { name: "to", type: "address", ...formatValue("address", to) },
        { name: "value", type: "uint256", ...formatValue("uint256", value) },
        dataNode,
      ],
    });
    off += 85 + dataLen;
    i++;
  }
  if (nodes.length > 0 && off !== len) {
    nodes.push({
      name: "(trailing)",
      type: "bytes",
      value: sliceBytes(hex, off),
      hint: "unparsed trailing bytes",
    });
  }
  return off === len || nodes.length > 0 ? nodes : [];
}

/** Walk nodes and attempt nested decoding for any plain bytes leaves. */
async function deepDecodeBytes(nodes: ParamNode[], opts: DecodeOptions, depth: number): Promise<void> {
  for (const node of nodes) {
    if (node.children) await deepDecodeBytes(node.children, opts, depth);
    if (
      node.type === "bytes" &&
      node.value?.startsWith("0x") &&
      !node.nested &&
      node.name !== "path" &&
      node.name !== "signature"
    ) {
      node.nested = await tryNestedCall(node.value as `0x${string}`, opts, depth);
    }
  }
}

// ── raw fallback ─────────────────────────────────────────────────────────────

/** Last-resort fallback: 32-byte words with their byte offsets. */
function rawWordNodes(hex: `0x${string}`): ParamNode[] {
  const len = byteLength(hex);
  const nodes: ParamNode[] = [];
  for (let off = 0; off < len; off += 32) {
    const end = Math.min(off + 32, len);
    nodes.push({
      name: `0x${off.toString(16).padStart(3, "0")}`,
      type: end - off === 32 ? "word" : `${end - off} bytes`,
      value: sliceBytes(hex, off, end),
    });
  }
  return nodes;
}
