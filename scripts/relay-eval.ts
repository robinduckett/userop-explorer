// Dev helper: run the decoder over the saved Relay samples and grade coverage —
// how much of each tree decoded vs fell back to guessed/raw.
import { decodeCalldata } from "../src/lib/decode.ts";
import { renderCall } from "../src/lib/format.ts";
import type { DecodedCall, ParamNode } from "../src/lib/types.ts";

const manifestPath =
  process.argv.find((a) => a.endsWith("manifest.json")) ?? "scripts/relay-samples/manifest.json";
const manifest: { file: string; selector: string; to: string; chainId: number; bytes: number }[] =
  await Bun.file(manifestPath).json();

/** Count calls in the decoded tree, bucketed by signature source. */
function grade(call: DecodedCall): { calls: number; bySource: Record<string, number> } {
  const bySource: Record<string, number> = {};
  let calls = 0;
  const walkCall = (c: DecodedCall) => {
    calls++;
    bySource[c.source] = (bySource[c.source] ?? 0) + 1;
    const walkNodes = (nodes: ParamNode[]) => {
      for (const n of nodes) {
        if (n.nested) walkCall(n.nested);
        if (n.children) walkNodes(n.children);
      }
    };
    walkNodes(c.params);
  };
  walkCall(call);
  return { calls, bySource };
}

const verbose = process.argv.includes("--verbose");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);

for (const m of manifest) {
  if (only && !m.file.includes(only)) continue;
  const data = (await Bun.file(m.file).text()).trim();
  const call = await decodeCalldata(data, { enrich: true, chainId: m.chainId, target: m.to });
  const g = grade(call);
  const fn = call.signature?.slice(0, 60) ?? call.selector;
  console.log(`\n━━ ${m.file} (${m.bytes}B, chain ${m.chainId})`);
  console.log(`   ${fn}`);
  console.log(`   calls in tree: ${g.calls} · sources: ${JSON.stringify(g.bySource)}${call.error ? ` · ERROR: ${call.error}` : ""}`);
  if (verbose) {
    for (const line of renderCall(call, { color: false })) console.log("   " + line);
  }
}
