import { parseAbiItem, toFunctionSignature, type AbiFunction } from "viem";
import { knownSignatures } from "./known.ts";
import type { SignatureSource } from "./types.ts";

export interface Candidate {
  /** Human-readable signature WITHOUT the `function ` prefix. */
  signature: string;
  source: SignatureSource;
}

const cache = new Map<string, Candidate[]>();
const TIMEOUT_MS = 7_000;

/** GET a JSON document with a hard timeout. */
async function fetchJson(url: string): Promise<any> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

/** Query the openchain.xyz signature database (spam-filtered). */
async function lookupOpenchain(selector: string): Promise<Candidate[]> {
  const data = await fetchJson(
    `https://api.openchain.xyz/signature-database/v1/lookup?function=${selector}&filter=true`,
  );
  const entries: { name: string }[] = data?.result?.function?.[selector] ?? [];
  return entries
    .filter((e) => e?.name)
    .map((e) => ({ signature: e.name, source: "openchain" as const }));
}

/** Query 4byte.directory, oldest entries first (newer dupes are usually spam). */
async function lookup4byte(selector: string): Promise<Candidate[]> {
  const data = await fetchJson(
    `https://www.4byte.directory/api/v1/signatures/?hex_signature=${selector}&ordering=created_at`,
  );
  const results: { id: number; text_signature: string }[] = data?.results ?? [];
  // oldest first — newer entries for an existing selector are usually spam
  results.sort((a, b) => a.id - b.id);
  return results
    .filter((r) => r?.text_signature)
    .map((r) => ({ signature: r.text_signature, source: "4byte" as const }));
}

/** Name-stripped canonical signature, so duplicates across sources collapse. */
function canonicalKey(sig: string): string {
  try {
    const item = parseAbiItem(`function ${sig.replace(/^function\s+/, "")}`);
    return toFunctionSignature(item as AbiFunction);
  } catch {
    return sig.replace(/\s+/g, "");
  }
}

export interface LookupResult {
  candidates: Candidate[];
  /** Set when remote lookups were attempted but every source failed. */
  offline: boolean;
}

/**
 * Find candidate signatures for a 4-byte selector. Bundled signatures are
 * included first (they carry param names and outrank database hits when
 * scoring), and OpenChain + 4byte.directory are always queried in parallel.
 */
export async function lookupSelector(selector: string): Promise<LookupResult> {
  selector = selector.toLowerCase();
  const cached = cache.get(selector);
  if (cached) return { candidates: cached, offline: false };

  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  const push = (c: Candidate) => {
    const key = canonicalKey(c.signature);
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(c);
  };

  for (const sig of knownSignatures().get(selector) ?? []) {
    push({ signature: sig.replace(/^function\s+/, ""), source: "known" });
  }

  const settled = await Promise.allSettled([lookupOpenchain(selector), lookup4byte(selector)]);
  let failures = 0;
  for (const result of settled) {
    if (result.status === "fulfilled") result.value.forEach(push);
    else failures++;
  }
  const offline = failures === settled.length;
  if (!offline) cache.set(selector, candidates);
  return { candidates, offline };
}
