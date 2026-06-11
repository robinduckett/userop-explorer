import { CalldataInputError } from "./types.ts";

/**
 * Normalize pasted calldata into canonical `0x…` lowercase hex.
 * Tolerates surrounding whitespace/newlines, an optional 0x prefix,
 * and surrounding quotes (common when copying from JSON).
 */
export function normalizeCalldata(input: string): `0x${string}` {
  let s = input.trim();
  // strip wrapping quotes from JSON copy/paste
  s = s.replace(/^["'`]+/, "").replace(/["'`,]+$/, "");
  // strip all internal whitespace (line-wrapped pastes)
  s = s.replace(/\s+/g, "");
  s = s.replace(/^0[xX]/, "");
  if (s.length === 0) {
    throw new CalldataInputError("Empty input — paste hex calldata, e.g. 0xa9059cbb…");
  }
  const bad = s.match(/[^0-9a-fA-F]/);
  if (bad) {
    throw new CalldataInputError(
      `Invalid hex character "${bad[0]}" at offset ${bad.index} (after 0x prefix removal)`,
    );
  }
  if (s.length % 2 !== 0) {
    throw new CalldataInputError(
      `Odd number of hex digits (${s.length}) — calldata must be whole bytes`,
    );
  }
  return ("0x" + s.toLowerCase()) as `0x${string}`;
}

/** Number of bytes encoded by a 0x-hex string. */
export function byteLength(hex: `0x${string}`): number {
  return (hex.length - 2) / 2;
}

/** Slice bytes out of a 0x-hex string: [start, end) in bytes. */
export function sliceBytes(hex: `0x${string}`, start: number, end?: number): `0x${string}` {
  return ("0x" + hex.slice(2 + start * 2, end === undefined ? undefined : 2 + end * 2)) as `0x${string}`;
}

/** Shorten long hex for display: keep head and tail. */
export function truncateHex(hex: string, max = 80): string {
  if (hex.length <= max) return hex;
  return `${hex.slice(0, max - 12)}…${hex.slice(-8)}`;
}
