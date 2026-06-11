import { formatUnits, maxUint256 } from "viem";
import { getNativeCurrency, getTokenInfo, type TokenInfo } from "./tokens.ts";
import { getUsdPrice, NATIVE_ADDRESS } from "./prices.ts";
import { byteLength, sliceBytes } from "./hex.ts";
import type { DecodedCall, ParamNode } from "./types.ts";

/**
 * Post-decode enrichment: resolves token metadata and USD values for the
 * decoded tree, and propagates call targets through nested calls so an
 * ERC-20 transfer inside a Safe batch knows which token it moves.
 *
 * All lookups are best-effort — failures simply leave nodes un-annotated.
 */

export interface EnrichServices {
  getToken(address: string, chainId: number): Promise<TokenInfo | null>;
  getNative(chainId: number): Promise<TokenInfo | null>;
  getUsdPrice(address: string, chainId: number): Promise<number | null>;
}

export interface EnrichOptions {
  chainId: number;
  /** The contract this calldata is sent to, when known. */
  target?: string;
}

const liveServices: EnrichServices = {
  getToken: getTokenInfo,
  getNative: getNativeCurrency,
  getUsdPrice,
};

// functions where, given the call target is a token, plain amount params are
// denominated in that token
const ERC20_FUNCTIONS = new Set([
  "transfer",
  "transferFrom",
  "approve",
  "mint",
  "burn",
  "permit",
  "increaseAllowance",
  "decreaseAllowance",
]);

const ERC20_AMOUNT = /^(amount|value|wad|addedValue|subtractedValue)$/;

// param names that denote which side of a swap a token is on
const TOKEN_IN = /^(tokenIn|srcToken|inputToken)$/;
const TOKEN_OUT = /^(tokenOut|dstToken|outputToken)$/;
const TOKEN_GENERIC = /^(token|asset|currency)$/;

const AMOUNT_IN = /^(amountIn|amountInMax|amountInMaximum|inputTokenAmount|amount)$/;
const AMOUNT_OUT = /^(amountOut|amountOutMin|amountOutMinimum|minReturnAmount|minOutputTokenAmount)$/;
const AMOUNT_GENERIC = /^(amount|value|wad|requestedAmount|amountMin|amountMinimum)$/;

// sibling address that is the target of a nested bytes call
const NESTED_TARGET = /^(to|target|dest|sender|account)$/;
// parallel-array pairs: address[] of targets alongside bytes[] of calldatas
const ARRAY_TARGETS = /^(dest|targets|to)$/;
const ARRAY_CALLDATAS = /^(func|data|calls|callDatas)$/;

/** Entry point: enrich a decoded call tree in place (best-effort, never throws). */
export async function enrichCall(
  call: DecodedCall,
  opts: EnrichOptions,
  services: EnrichServices = liveServices,
): Promise<void> {
  await enrichOneCall(call, opts.chainId, opts.target, services);
}

/** Enrich one call: resolve its target token, then walk its parameter scopes. */
async function enrichOneCall(
  call: DecodedCall,
  chainId: number,
  target: string | undefined,
  services: EnrichServices,
): Promise<void> {
  if (call.error) return;

  if (target) {
    call.target = target;
    const token = await services.getToken(target, chainId).catch(() => null);
    if (token) {
      call.targetLabel = token.name ? `${token.symbol} · ${token.name}` : token.symbol;
      if (call.functionName && ERC20_FUNCTIONS.has(call.functionName)) {
        const price = await services.getUsdPrice(token.address, chainId).catch(() => null);
        for (const p of call.params) {
          if (isUintType(p.type) && ERC20_AMOUNT.test(p.name)) annotateAmount(p, token, price);
        }
      }
    }
  }

  await enrichScope(call.params, chainId, services, undefined);
}

/**
 * Enrich one "scope" — a set of sibling nodes (top-level params, or the
 * components of one tuple). Token/amount pairing and nested-target
 * resolution both work on siblings.
 */
async function enrichScope(
  nodes: ParamNode[],
  chainId: number,
  services: EnrichServices,
  parent: ParamNode | undefined,
): Promise<void> {
  // ── 1. parallel arrays: executeBatch(address[] dest, bytes[] func) ───────
  const targetsArray = nodes.find((n) => n.type === "address[]" && ARRAY_TARGETS.test(n.name) && n.children);
  const calldatasArray = nodes.find((n) => n.type === "bytes[]" && ARRAY_CALLDATAS.test(n.name) && n.children);
  const pairedNested = new Set<DecodedCall>();
  if (targetsArray?.children && calldatasArray?.children &&
      targetsArray.children.length === calldatasArray.children.length) {
    for (let i = 0; i < calldatasArray.children.length; i++) {
      const nested = calldatasArray.children[i]!.nested;
      if (nested) {
        pairedNested.add(nested);
        await enrichOneCall(nested, chainId, targetsArray.children[i]!.value, services);
      }
    }
  }

  // ── 2. nested calls inherit the sibling to/target/dest/sender address ────
  let targetNode = nodes.find((n) => n.type === "address" && NESTED_TARGET.test(n.name));
  // positional fallback for name-less signatures, e.g. (address,uint256,bytes)
  // tuples decoded from the public databases: a lone address sibling of
  // nested calldata is its target — but only in call-tuple-sized scopes, so
  // wide structs (swap descriptors etc.) never trigger it
  if (!targetNode && nodes.length <= 4) {
    const addresses = nodes.filter((n) => n.type === "address");
    const hasNested = nodes.some((n) => n.nested);
    if (addresses.length === 1 && hasNested && isGenericName(addresses[0]!.name)) {
      targetNode = addresses[0];
    }
  }
  for (const node of nodes) {
    if (node.nested && !pairedNested.has(node.nested)) {
      await enrichOneCall(node.nested, chainId, targetNode?.value, services);
    }
    if (node.children) {
      for (const child of node.children) {
        if (child.nested && !pairedNested.has(child.nested) && node !== calldatasArray) {
          // arrays of bytes without a target pairing: still enrich, no target
          await enrichOneCall(child.nested, chainId, undefined, services);
        }
      }
    }
  }

  // ── 3. resolve token params in this scope ────────────────────────────────
  let tokenIn: TokenInfo | null = null;
  let tokenOut: TokenInfo | null = null;
  let tokenGeneric: TokenInfo | null = null;
  for (const node of nodes) {
    if (node.type === "address" && node.value) {
      let role: "in" | "out" | "generic" | null = null;
      if (TOKEN_IN.test(node.name)) role = "in";
      else if (TOKEN_OUT.test(node.name)) role = "out";
      else if (TOKEN_GENERIC.test(node.name)) role = "generic";
      if (!role) continue;
      const info = await services.getToken(node.value, chainId).catch(() => null);
      if (!info) continue;
      annotateTokenNode(node, info);
      if (role === "in") tokenIn = info;
      else if (role === "out") tokenOut = info;
      else tokenGeneric = info;
    }
    // swap paths give us both ends: address[] path or packed V3 bytes path
    if (node.name === "path") {
      const ends = pathEndpoints(node);
      if (ends) {
        tokenIn ??= await services.getToken(ends[0], chainId).catch(() => null);
        tokenOut ??= await services.getToken(ends[1], chainId).catch(() => null);
      }
    }
  }

  // WRAP_ETH / UNWRAP_WETH command inputs are denominated in the native token
  const nativeScope =
    // command nodes always carry their label as the value
    parent?.type === "command" && /^(WRAP_ETH|UNWRAP_WETH)/.test(parent.value!);

  // ── 4. annotate amounts using the resolved tokens ────────────────────────
  for (const node of nodes) {
    if (!isUintType(node.type) || node.value === undefined) continue;
    let token: TokenInfo | null = null;
    if (nativeScope && AMOUNT_GENERIC.test(node.name)) token = await services.getNative(chainId);
    else if (tokenIn && AMOUNT_IN.test(node.name)) token = tokenIn;
    else if (tokenOut && AMOUNT_OUT.test(node.name)) token = tokenOut;
    else if (tokenGeneric && AMOUNT_GENERIC.test(node.name)) token = tokenGeneric;
    if (!token) continue;
    const price = await services.getUsdPrice(token.address, chainId).catch(() => null);
    annotateAmount(node, token, price);
  }

  // ── 5. native value transfers: (to, value, data) shapes ──────────────────
  const valueNode = nodes.find(
    (n) =>
      isUintType(n.type) &&
      (n.name === "value" ||
        (nodes.length <= 4 && targetNode && isGenericName(targetNode.name) && isGenericName(n.name) && n.type === "uint256")),
  );
  const hasCallShape =
    targetNode &&
    nodes.some(
      (n) =>
        n.type.startsWith("bytes") &&
        (/^(data|func|callData)$/.test(n.name) || (isGenericName(targetNode!.name) && isGenericName(n.name))),
    );
  if (valueNode?.value && hasCallShape && BigInt(valueNode.value) > 0n) {
    const native = await services.getNative(chainId).catch(() => null);
    if (native) {
      const price = await services.getUsdPrice(NATIVE_ADDRESS, chainId).catch(() => null);
      annotateAmount(valueNode, native, price);
    }
  }

  // ── 6. recurse into tuples / arrays ──────────────────────────────────────
  for (const node of nodes) {
    if (node.children) await enrichScope(node.children, chainId, services, node);
  }
}

// ── helpers ──────────────────────────────────────────────────────────────────

/** Whether a Solidity type is an integer (uint/int of any width). */
function isUintType(type: string): boolean {
  return /^u?int\d*$/.test(type);
}

/** Synthesized names from name-less signatures: arg0, [2], word3… */
function isGenericName(name: string): boolean {
  return /^(arg\d+|\[\d+\]|word\d+)$/.test(name);
}

/** First and last token of a swap path: address[] children or packed V3 bytes. */
function pathEndpoints(node: ParamNode): [string, string] | null {
  if (node.type === "address[]" && node.children && node.children.length >= 2) {
    // address leaves always carry a value
    return [node.children[0]!.value!, node.children[node.children.length - 1]!.value!];
  }
  if (node.type === "bytes" && node.value && byteLength(node.value as `0x${string}`) >= 43) {
    const hex = node.value as `0x${string}`;
    const len = byteLength(hex);
    return [sliceBytes(hex, 0, 20), sliceBytes(hex, len - 20, len)];
  }
  return null;
}

/** Add a symbol/decimals hint to a token address node. */
function annotateTokenNode(node: ParamNode, info: TokenInfo): void {
  if (node.hint?.includes(info.symbol)) return;
  const label = `${info.symbol} · ${info.decimals} dec`;
  node.hint = node.hint ? `${label} · ${node.hint}` : label;
}

/** Rewrite an amount node's hint with decimals-adjusted token + USD values. */
function annotateAmount(node: ParamNode, token: TokenInfo, price: number | null): void {
  /* v8 ignore next -- @preserve: callers pre-filter on node.value being present */
  if (node.value === undefined) return;
  let v: bigint;
  try {
    v = BigInt(node.value);
    /* v8 ignore start -- @preserve: uint nodes always carry decimal strings from formatValue */
  } catch {
    return;
  }
  /* v8 ignore stop -- @preserve */
  if (v === maxUint256) return; // keep the "max uint256 (unlimited)" hint
  if (node.hint?.includes(` ${token.symbol}`)) return; // already annotated

  const human = trimZeros(formatUnits(v, token.decimals));
  let hint = `${human} ${token.symbol}`;
  if (price !== null && v > 0n) {
    const usd = Number(human) * price;
    if (isFinite(usd)) hint += usd < 0.01 ? " (<$0.01)" : ` (${formatUsd(usd)})`;
  }
  // the generic ×10¹⁸ scaling hint is noise once we know real decimals
  const prior = node.hint?.replace(/[\d.,]+ ×10¹⁸/g, "").replace(/^[\s·]+|[\s·]+$/g, "");
  node.hint = [hint, prior].filter(Boolean).join(" · ");
}

/** Round a USD value for display: cents under $1k, whole dollars above. */
function formatUsd(usd: number): string {
  return (
    "$" +
    usd.toLocaleString("en-US", {
      minimumFractionDigits: usd < 1_000 ? 2 : 0,
      maximumFractionDigits: usd < 1_000 ? 2 : 0,
    })
  );
}

/** Strip trailing zeros from a decimal string. */
function trimZeros(s: string): string {
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}
