import { formatUnits, getAddress, maxUint256 } from "viem";
import { KNOWN_ADDRESSES } from "./known.ts";

export interface FormattedValue {
  value: string;
  hint?: string;
}

const TS_MIN = 1_300_000_000n; // ~2011
const TS_MAX = 2_500_000_000n; // ~2049

// names where a value in the unix-timestamp range is almost certainly NOT a time
const NOT_TIME = /fee|gas|price|amount|value|wad|shares|assets|bips|wei/i;

/** Format a decoded leaf value with optional human-readable hints. */
export function formatValue(type: string, raw: unknown, name?: string): FormattedValue {
  if (type === "address") {
    const addr = getAddress(String(raw));
    const label = KNOWN_ADDRESSES[addr.toLowerCase()];
    return { value: addr, hint: label };
  }
  if (type === "bool") return { value: String(raw) };
  if (type === "string") return { value: JSON.stringify(raw) };
  if (type.startsWith("uint") || type.startsWith("int")) {
    return formatInteger(BigInt(raw as any), name);
  }
  if (type === "bytes" || /^bytes\d+$/.test(type)) {
    const hex = String(raw);
    const bytes = (hex.length - 2) / 2;
    return {
      value: hex,
      hint: type === "bytes" && bytes > 0 ? `${bytes} bytes` : undefined,
    };
  }
  return { value: String(raw) };
}

/** Format an integer with max-uint / timestamp / ×10¹⁸ hints. */
function formatInteger(v: bigint, name?: string): FormattedValue {
  if (v === maxUint256) return { value: v.toString(), hint: "max uint256 (unlimited)" };
  if (v >= TS_MIN && v <= TS_MAX && !(name && NOT_TIME.test(name))) {
    const iso = new Date(Number(v) * 1000).toISOString().replace(".000Z", "Z");
    return { value: v.toString(), hint: `unix time → ${iso}` };
  }
  if (v >= 10n ** 15n && v <= 10n ** 28n) {
    const asEther = trimZeros(formatUnits(v, 18));
    return { value: v.toString(), hint: `${asEther} ×10¹⁸` };
  }
  return { value: v.toString() };
}

/** Strip trailing zeros from a decimal string. */
function trimZeros(s: string): string {
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}
