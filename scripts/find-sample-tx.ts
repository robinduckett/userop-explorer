// Dev helper: scan recent mainnet blocks for a tx to a contract we special-case
// (Universal Router / EntryPoint) and print its calldata for manual testing.
export {};
const RPCS = [
  "https://ethereum-rpc.publicnode.com",
  "https://cloudflare-eth.com",
  "https://eth.drpc.org",
  "https://eth.llamarpc.com",
];
let activeRpc: string | null = null;

/** JSON-RPC call with per-URL failover across the public endpoints. */
async function rpc(method: string, params: unknown[]): Promise<any> {
  const urls = activeRpc ? [activeRpc] : RPCS;
  let lastErr: unknown;
  for (const url of urls) {
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(10_000),
      });
      const json: any = await r.json();
      if (json.error) throw new Error(JSON.stringify(json.error));
      activeRpc = url;
      return json.result;
    } catch (err) {
      lastErr = err;
      activeRpc = null;
    }
  }
  throw lastErr;
}

const targets = new Set([
  "0x66a9893cc07d91d95644aedd05d03f95e1dba8af", // Universal Router v2
  "0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad", // Universal Router
  "0x5ff137d4b0fdcd49dca30c7cf57e578a026d2789", // EntryPoint v0.6
  "0x0000000071727de22e5e9d8baf0edac6f37da032", // EntryPoint v0.7
]);

let blockNum = BigInt(await rpc("eth_blockNumber", []));
for (let i = 0; i < 15; i++) {
  const block = await rpc("eth_getBlockByNumber", ["0x" + blockNum.toString(16), true]);
  for (const tx of block.transactions) {
    if (tx.to && targets.has(tx.to.toLowerCase()) && tx.input.length > 200) {
      console.error(`to=${tx.to.toLowerCase()} hash=${tx.hash}`);
      console.log(tx.input);
      process.exit(0);
    }
  }
  blockNum--;
}
console.error("no matching tx found in recent blocks");
process.exit(1);
