import { truncateHex } from "../lib/hex.ts";
import type { DecodedCall, ParamNode } from "../lib/types.ts";

/**
 * Flattens a DecodedCall into selectable single-line rows for the TUI,
 * honoring a set of collapsed node ids. Pure functions — no rendering.
 */

export type SegmentRole =
  | "fn" // function name
  | "sig" // rest of signature
  | "badge" // [source ✓]
  | "meta" // selector / target / byte count
  | "note"
  | "error"
  | "name" // param name
  | "type"
  | "punct"
  | "address"
  | "number"
  | "bytes"
  | "string"
  | "bool"
  | "command"
  | "hint"
  | "summary"; // collapsed-subtree summary

export interface Segment {
  text: string;
  role: SegmentRole;
}

export interface Row {
  /** Stable path-based id; used for collapse state. */
  id: string;
  depth: number;
  /** "leaf" rows aren't collapsible. */
  marker: "expanded" | "collapsed" | "leaf";
  segments: Segment[];
  /** Id of the collapsible ancestor row (for jump-to-parent). */
  parentId?: string;
}

const MAX_VALUE_CHARS = 66;

/** Flatten a decoded call into rows, omitting subtrees of collapsed ids. */
export function flattenCall(call: DecodedCall, collapsed: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  pushCall(rows, call, "r", 0, collapsed, undefined);
  return rows;
}

/** All ids that can be collapsed (for collapse-all). */
export function collectCollapsibleIds(call: DecodedCall): string[] {
  const rows = flattenCall(call, new Set());
  return rows.filter((r) => r.marker !== "leaf").map((r) => r.id);
}

/** Emit header/meta/note rows for a call, then its parameter rows. */
function pushCall(
  rows: Row[],
  call: DecodedCall,
  id: string,
  depth: number,
  collapsed: ReadonlySet<string>,
  parentId: string | undefined,
): void {
  // header
  const header: Segment[] = [];
  if (call.signature) {
    const paren = call.signature.indexOf("(");
    header.push(
      { text: paren > 0 ? call.signature.slice(0, paren) : call.signature, role: "fn" },
      { text: paren > 0 ? call.signature.slice(paren) : "", role: "sig" },
    );
  } else if (call.error) {
    header.push({ text: `✗ ${call.error}`, role: "error" });
  } else if (call.selector === "(none)") {
    header.push({ text: "(abi-encoded data)", role: "name" });
  } else {
    header.push(
      { text: call.selector, role: "bytes" },
      { text: " (unknown function)", role: "meta" },
    );
  }
  header.push({ text: `  [${call.source}${call.exact ? " ✓" : ""}]`, role: "badge" });
  rows.push({ id: `${id}.h`, depth, marker: "leaf", segments: header, parentId });

  // meta line
  if (call.selector.startsWith("0x") && call.signature) {
    let meta = `selector ${call.selector} · ${call.byteLength} bytes`;
    if (call.target) {
      meta += ` · to ${call.targetLabel ? `${call.targetLabel} (${truncateHex(call.target, 14)})` : truncateHex(call.target, 14)}`;
    }
    rows.push({ id: `${id}.m`, depth, marker: "leaf", segments: [{ text: meta, role: "meta" }], parentId });
  }
  if (call.note) {
    rows.push({ id: `${id}.note`, depth, marker: "leaf", segments: [{ text: `ℹ ${call.note}`, role: "note" }], parentId });
  }

  call.params.forEach((p, i) => pushNode(rows, p, `${id}.${i}`, depth + 1, collapsed, parentId));

  if (call.alternatives?.length) {
    rows.push({
      id: `${id}.alt`,
      depth: depth + 1,
      marker: "leaf",
      segments: [{ text: `other candidates: ${call.alternatives.join(" · ")}`, role: "meta" }],
      parentId,
    });
  }
}

/** Emit the row for one node and, unless collapsed, its descendants. */
function pushNode(
  rows: Row[],
  node: ParamNode,
  id: string,
  depth: number,
  collapsed: ReadonlySet<string>,
  parentId: string | undefined,
): void {
  const collapsible = Boolean(node.children?.length || node.nested);
  const isCollapsed = collapsible && collapsed.has(id);

  const segments: Segment[] = [
    { text: node.name, role: "name" },
    { text: ` ${node.type}`, role: "type" },
  ];
  if (node.value !== undefined) {
    const text = node.children?.length && node.type !== "command" ? truncateHex(node.value, 50) : displayValue(node);
    segments.push({ text: " = ", role: "punct" });
    segments.push({ text, role: valueRole(node.type) });
  }
  if (node.hint) segments.push({ text: `  · ${node.hint}`, role: "hint" });
  if (isCollapsed) segments.push({ text: `  ${collapsedSummary(node)}`, role: "summary" });

  rows.push({
    id,
    depth,
    marker: collapsible ? (isCollapsed ? "collapsed" : "expanded") : "leaf",
    segments,
    parentId,
  });

  if (isCollapsed) return;

  node.children?.forEach((child, i) => pushNode(rows, child, `${id}.${i}`, depth + 1, collapsed, id));
  if (node.nested) {
    rows.push({
      id: `${id}.n.l`,
      depth: depth + 1,
      marker: "leaf",
      segments: [{ text: "↳ decoded:", role: "meta" }],
      parentId: id,
    });
    pushCall(rows, node.nested, `${id}.n`, depth + 1, collapsed, id);
  }
}

/** Short summary shown on a collapsed row: nested fn name or item count. */
function collapsedSummary(node: ParamNode): string {
  if (node.nested) {
    const fn = node.nested.functionName ?? node.nested.selector;
    return `… ${fn}(…)`;
  }
  // only reachable for collapsible nodes, which always have children here
  const n = node.children!.length;
  return `… ${n} item${n === 1 ? "" : "s"}`;
}

/** Truncate long hex for single-line display. */
function displayValue(node: ParamNode): string {
  const v = node.value!; // guarded by the caller
  return v.startsWith("0x") ? truncateHex(v, MAX_VALUE_CHARS) : v;
}

/** Map a Solidity type to its display color role. */
function valueRole(type: string): SegmentRole {
  if (type === "address") return "address";
  if (type === "bool") return "bool";
  if (type === "string") return "string";
  if (type === "command") return "command";
  if (type.startsWith("uint") || type.startsWith("int")) return "number";
  return "bytes";
}

/** Build the single text line for a row (marker + indent + segments). */
export function rowText(row: Row): string {
  const marker = row.marker === "leaf" ? "  " : row.marker === "expanded" ? "▾ " : "▸ ";
  return "  ".repeat(row.depth) + marker + row.segments.map((s) => s.text).join("");
}
