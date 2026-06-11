import { truncateHex } from "./hex.ts";
import type { DecodedCall, ParamNode } from "./types.ts";

export interface FormatOptions {
  color?: boolean;
  /** Show full hex blobs instead of truncating long values. */
  full?: boolean;
}

const ESC = "\x1b[";
const codes = {
  reset: "0m",
  bold: "1m",
  dim: "2m",
  red: "31m",
  green: "32m",
  yellow: "33m",
  blue: "34m",
  magenta: "35m",
  cyan: "36m",
  gray: "90m",
};

type Paint = (s: string) => string;

/** Build per-color paint functions (no-ops when color is disabled). */
function painters(color: boolean): Record<keyof typeof codes, Paint> {
  const out = {} as Record<keyof typeof codes, Paint>;
  for (const key of Object.keys(codes) as (keyof typeof codes)[]) {
    out[key] = color ? (s) => `${ESC}${codes[key]}${s}${ESC}${codes.reset}` : (s) => s;
  }
  return out;
}

const SOURCE_BADGE: Record<string, string> = {
  verified: "verified ABI",
  known: "bundled",
  openchain: "openchain.xyz",
  "4byte": "4byte.directory",
  guessed: "guessed",
  "raw-words": "raw",
};

/** Render a decoded call as terminal lines (with ANSI colors by default). */
export function renderCall(call: DecodedCall, opts: FormatOptions = {}): string[] {
  const color = opts.color ?? true;
  const c = painters(color);
  const lines: string[] = [];
  renderCallInto(lines, call, "", c, opts);
  return lines;
}

/** Append the rendered lines for one call (header, meta, params) to `lines`. */
function renderCallInto(
  lines: string[],
  call: DecodedCall,
  indent: string,
  c: Record<keyof typeof codes, Paint>,
  opts: FormatOptions,
): void {
  // header
  const badge = c.gray(`[${SOURCE_BADGE[call.source]}${call.exact ? " ✓" : ""}]`);
  if (call.signature) {
    const sig = call.signature;
    const paren = sig.indexOf("(");
    const name = paren > 0 ? sig.slice(0, paren) : sig;
    const rest = paren > 0 ? sig.slice(paren) : "";
    lines.push(`${indent}${c.bold(c.cyan(name))}${c.cyan(rest)}  ${badge}`);
  } else if (call.error) {
    lines.push(`${indent}${c.red("✗ " + call.error)}`);
  } else if (call.selector === "(none)") {
    lines.push(`${indent}${c.yellow("(abi-encoded data)")}  ${badge}`);
  } else {
    lines.push(`${indent}${c.yellow(call.selector)} ${c.dim("(unknown function)")}  ${badge}`);
  }
  if (call.selector.startsWith("0x") && call.signature) {
    let meta = `selector ${call.selector} · ${call.byteLength} bytes`;
    if (call.target) {
      meta += ` · to ${call.targetLabel ? `${call.targetLabel} (${truncateHex(call.target, 14)})` : call.target}`;
    }
    lines.push(`${indent}${c.gray(meta)}`);
  }
  if (call.note) lines.push(`${indent}${c.gray("ℹ " + call.note)}`);

  renderNodes(lines, call.params, indent, c, opts);

  if (call.alternatives && call.alternatives.length > 0) {
    lines.push(`${indent}${c.gray(`other candidates: ${call.alternatives.join(" · ")}`)}`);
  }
}

/** Render sibling nodes with box-drawing branch guides. */
function renderNodes(
  lines: string[],
  nodes: ParamNode[],
  indent: string,
  c: Record<keyof typeof codes, Paint>,
  opts: FormatOptions,
): void {
  nodes.forEach((node, i) => {
    const last = i === nodes.length - 1;
    const branch = last ? "└─ " : "├─ ";
    const cont = last ? "   " : "│  ";
    renderNode(lines, node, indent + branch, indent + cont, c, opts);
  });
}

/** Render one node line (plus its children / nested call when present). */
function renderNode(
  lines: string[],
  node: ParamNode,
  branchIndent: string,
  childIndent: string,
  c: Record<keyof typeof codes, Paint>,
  opts: FormatOptions,
): void {
  const label = `${c.yellow(node.name)} ${c.gray(node.type)}`;

  if (node.children && node.children.length > 0) {
    // branch nodes can still carry a label value (e.g. command names)
    const branchValue = node.value !== undefined ? ` ${c.dim("=")} ${paintValue(node.type === "command" ? node.value : truncateHex(node.value, 50), node.type, c)}` : "";
    const branchHint = node.hint ? `  ${c.magenta("· " + node.hint)}` : "";
    lines.push(`${branchIndent}${label}${branchValue}${branchHint}`);
    renderNodes(lines, node.children, childIndent, c, opts);
    return;
  }

  let valueText = node.value ?? "";
  if (!opts.full && valueText.startsWith("0x")) valueText = truncateHex(valueText, 88);
  const painted = paintValue(valueText, node.type, c);
  const hint = node.hint ? `  ${c.magenta("· " + node.hint)}` : "";

  if (node.nested) {
    lines.push(`${branchIndent}${label} ${c.dim("=")} ${painted}${hint}`);
    lines.push(`${childIndent}${c.dim("↳ decoded:")}`);
    renderCallInto(lines, node.nested, childIndent + "  ", c, opts);
    return;
  }

  if (node.value === undefined && !node.children) {
    lines.push(`${branchIndent}${label} ${c.gray("(empty)")}`);
    return;
  }
  lines.push(`${branchIndent}${label} ${c.dim("=")} ${painted}${hint}`);
}

/** Color a value by its Solidity type. */
function paintValue(value: string, type: string, c: Record<keyof typeof codes, Paint>): string {
  if (type === "address") return c.green(value);
  if (type === "bool") return value === "true" ? c.green(value) : c.red(value);
  if (type === "command") return c.bold(c.blue(value));
  if (type.startsWith("uint") || type.startsWith("int")) return c.cyan(value);
  if (type.startsWith("bytes") || type === "word") return c.dim(value);
  return value;
}

/** Serialize for --json output (already string-safe — no BigInts in the tree). */
export function toJson(call: DecodedCall): string {
  return JSON.stringify(call, null, 2);
}
