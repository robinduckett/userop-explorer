// Dev helper: collect recent transactions to Relay's EVM swap-source routers
// (api.relay.link/swap-sources) and save them for decoder verification.
export {};

const CHAINS: { chainId: number; rpc: string; blocks: number }[] = [
  { chainId: 1, rpc: "https://ethereum-rpc.publicnode.com", blocks: 40 },
  { chainId: 8453, rpc: "https://base-rpc.publicnode.com", blocks: 60 },
  { chainId: 42161, rpc: "https://arbitrum-one-rpc.publicnode.com", blocks: 80 },
  { chainId: 56, rpc: "https://bsc-rpc.publicnode.com", blocks: 40 },
];

// Relay swap sources → their router contracts (well-known deployments)
const PARTNERS: Record<string, string> = {
  "0xcf5540fffcdc3d510b18bfca6d2b9987b0772559": "Odos Router v2",
  "0x13f4ea83d0bd40e75c8222255bc855a974568dd4": "PancakeSwap Smart Router",
  "0x6131b5fae19ea4f9d964eac0408e4408b66337b5": "KyberSwap MetaAggregation",
  "0x6352a56caadc4f1e25cd6c75970fa768a3304e64": "OpenOcean Exchange",
  "0xbbbbbbb520d69a9775e85b458c58c648259fad5f": "Bebop JAM Settlement",
  "0xfd1e07b76e7b507dcb7d3a3fbc522d4f4e58aaad": "Sushi RouteProcessor", // best-effort
  "0xac041df48df9791b0654f1dbbf2cc8450c5f2e9d": "Magpie Router", // best-effort
};

interface Hit {
  to: string;
  label: string;
  chainId: number;
  hash: string;
  bytes: number;
  data: string;
  selector: string;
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

const hits = new Map<string, Hit>(); // best per (partner, selector)

for (const chain of CHAINS) {
  try {
    let blockNum = BigInt(await rpc(chain.rpc, "eth_blockNumber", []));
    for (let i = 0; i < chain.blocks; i++) {
      const block = await rpc(chain.rpc, "eth_getBlockByNumber", ["0x" + blockNum.toString(16), true]);
      blockNum--;
      for (const tx of block?.transactions ?? []) {
        const label = tx.to ? PARTNERS[tx.to.toLowerCase()] : undefined;
        if (!label || !tx.input || tx.input.length < 10) continue;
        const selector = tx.input.slice(0, 10).toLowerCase();
        const key = `${label}:${selector}`;
        const bytes = (tx.input.length - 2) / 2;
        const existing = hits.get(key);
        if (existing && existing.bytes >= bytes) continue;
        hits.set(key, { to: tx.to.toLowerCase(), label, chainId: chain.chainId, hash: tx.hash, bytes, data: tx.input, selector });
      }
    }
    console.error(`chain ${chain.chainId}: done (${hits.size} partner hits so far)`);
  } catch (err) {
    console.error(`chain ${chain.chainId} failed: ${err instanceof Error ? err.message : err}`);
  }
}

const manifest: any[] = [];
let i = 0;
for (const hit of hits.values()) {
  const file = `scripts/partner-samples/${String(i++).padStart(2, "0")}-${hit.selector.slice(2)}.txt`;
  await Bun.write(file, hit.data);
  manifest.push({ file, selector: hit.selector, to: hit.to, toLabel: hit.label, chainId: hit.chainId, bytes: hit.bytes, hash: hit.hash });
}
await Bun.write("scripts/partner-samples/manifest.json", JSON.stringify(manifest, null, 2));
for (const m of manifest) console.log(`${m.file}  ${m.bytes}B  chain=${m.chainId}  ${m.toLabel}`);
