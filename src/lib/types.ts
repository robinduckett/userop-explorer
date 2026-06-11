/** Where a decoded signature came from. */
export type SignatureSource =
  | "verified" // ABI fetched from Sourcify/Etherscan for a given address
  | "known" // bundled curated signature list
  | "openchain" // api.openchain.xyz signature database
  | "4byte" // 4byte.directory
  | "guessed" // ABI shape inferred from the raw words (abi-guesser)
  | "raw-words"; // nothing matched — raw 32-byte word dump

export interface ParamNode {
  /** Parameter name, or a synthesized one like `arg0` / `[2]` / `word3`. */
  name: string;
  /** Solidity type, e.g. `uint256`, `address`, `(address,uint256)[]`. */
  type: string;
  /** Formatted leaf value (absent for tuples/arrays with children). */
  value?: string;
  /** Human hint: checksummed names, ether amounts, timestamps, etc. */
  hint?: string;
  /** Tuple components or array elements. */
  children?: ParamNode[];
  /** When a `bytes` value itself decoded as a call, the nested decode. */
  nested?: DecodedCall;
}

export interface DecodedCall {
  /** 4-byte selector (`0x…`), or `(none)` for selector-less ABI blobs. */
  selector: string;
  /** Full signature used for decoding, if any. */
  signature: string | null;
  functionName: string | null;
  source: SignatureSource;
  /** True when re-encoding the decoded args reproduces the input exactly. */
  exact: boolean;
  params: ParamNode[];
  /** Other candidate signatures that also matched this selector. */
  alternatives?: string[];
  /** Informational note (e.g. lookups failed / offline). */
  note?: string;
  error?: string;
  /** Total calldata size in bytes. */
  byteLength: number;
  /** Contract this call targets, when derivable (CLI flag or nested context). */
  target?: string;
  /** Human label for the target, e.g. `USDC · USD Coin`. */
  targetLabel?: string;
}

/** Thrown for malformed user input (bad hex etc.) — distinct from decode failures. */
export class CalldataInputError extends Error {}
