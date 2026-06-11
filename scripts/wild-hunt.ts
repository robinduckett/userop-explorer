// Dev helper: scan recent blocks on several chains for nasty calldata —
// large payloads to notoriously complex protocols — and save unique-selector
// samples for decoder stress testing.
export {};

const CHAINS: { chainId: number; rpc: string; blocks: number }[] = [
  { chainId: 1, rpc: "https://ethereum-rpc.publicnode.com", blocks: 15 },
  { chainId: 8453, rpc: "https://base-rpc.publicnode.com", blocks: 20 },
  { chainId: 42161, rpc: "https://arbitrum-one-rpc.publicnode.com", blocks: 20 },
];

// contracts whose calldata is famously convoluted — strong bonus
const PRIORITY: Record<string, string> = {
  "0x00000000000000adc04c56bf30ac9d3c0aaf14dc": "Seaport 1.6",
  "0x0000000000000068f116a894984e2db1123eb395": "Seaport 1.6 (alt)",
  "0x9008d19f58aabd9ed0d60971565aa8510560ab41": "CoW Settlement",
  "0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad": "Universal Router",
  "0x66a9893cc07d91d95644aedd05d03f95e1dba8af": "Universal Router v2",
  "0x111111125421ca6dc452d289314280a0f8842a65": "1inch v6",
  "0x6131b5fae19ea4f9d964eac0408e4408b66337b5": "KyberSwap",
  "0x6a000f20005980200259b80c5102003040001068": "ParaSwap v6",
  "0xdef1c0ded9bec7f1a1670819833240f027b25eff": "0x ExchangeProxy",
  "0x40a2accbd92bca938b02010e17a5b8929b49130d": "Safe MultiSendCallOnly",
  "0x9641d764fc13c8b624c04430c7356c1c7c8102e2": "Safe MultiSendCallOnly 1.4",
  "0x38869bf66a61cf6bdb996a6ae40d5853fd43b526": "Safe MultiSend 1.4",
};

// selectors already covered by the relay sample set (skip)
const relayManifest: { selector: string }[] = await Bun.file("scripts/relay-samples/manifest.json")
  .json()
  .catch(() => []);
const seen = new Set(relayManifest.map((m) => m.selector));

interface Candidate {
  selector: string;
  to: string;
  toLabel?: string;
  chainId: number;
  hash: string;
  bytes: number;
  data: string;
  score: number;
}

/** Single JSON-RPC call against one endpoint with a hard timeout. */
async function rpc(url: string, method: string, params: unknown[]): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  const json: any = await res.json();
  if (json.error) throw new Error(JSON.stringify(json.error));
  return json.result;
}

const candidates = new Map<string, Candidate>(); // best per selector

for (const chain of CHAINS) {
  try {
    let blockNum = BigInt(await rpc(chain.rpc, "eth_blockNumber", []));
    for (let i = 0; i < chain.blocks; i++) {
      const block = await rpc(chain.rpc, "eth_getBlockByNumber", ["0x" + blockNum.toString(16), true]);
      blockNum--;
      for (const tx of block?.transactions ?? []) {
        if (!tx.to || !tx.input || tx.input.length < 1538) continue; // >768 bytes
        const selector = tx.input.slice(0, 10).toLowerCase();
        if (seen.has(selector)) continue;
        const to = tx.to.toLowerCase();
        const bytes = (tx.input.length - 2) / 2;
        const toLabel = PRIORITY[to];
        const score = bytes + (toLabel ? 1_000_000 : 0);
        const existing = candidates.get(selector);
        if (existing && existing.score >= score) continue;
        candidates.set(selector, { selector, to, toLabel, chainId: chain.chainId, hash: tx.hash, bytes, data: tx.input, score });
      }
    }
    console.error(`chain ${chain.chainId}: scanned ${chain.blocks} blocks, ${candidates.size} selectors so far`);
  } catch (err) {
    console.error(`chain ${chain.chainId} failed: ${err instanceof Error ? err.message : err}`);
  }
}

// rank: priority targets first (each unique target counted once), then size
const ranked = [...candidates.values()].sort((a, b) => b.score - a.score);
const top: Candidate[] = [];
const usedTargets = new Set<string>();
for (const c of ranked) {
  if (top.length >= 10) break;
  if (c.toLabel && usedTargets.has(c.to)) continue; // diversity across priority targets
  usedTargets.add(c.to);
  top.push(c);
}

const manifest: any[] = [];
for (let i = 0; i < top.length; i++) {
  const c = top[i]!;
  const file = `scripts/wild-samples/${String(i).padStart(2, "0")}-${c.selector.slice(2)}.txt`;
  await Bun.write(file, c.data);
  manifest.push({ file, selector: c.selector, to: c.to, toLabel: c.toLabel, chainId: c.chainId, bytes: c.bytes, hash: c.hash });
}
await Bun.write("scripts/wild-samples/manifest.json", JSON.stringify(manifest, null, 2));
for (const m of manifest) {
  console.log(`${m.file}  ${m.bytes}B  chain=${m.chainId}  to=${m.toLabel ?? m.to}`);
}
