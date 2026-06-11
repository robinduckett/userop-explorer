// Dev helper: trawl recent Relay.link requests for complex public calldata
// and save the most interesting candidates as decoder test inputs.
export {};

interface Candidate {
  selector: string;
  to: string;
  chainId: number;
  hash?: string;
  bytes: number;
  data: string;
  dir: "in" | "out";
}

const candidates = new Map<string, Candidate>(); // best (longest) per selector

/** Track the largest payload seen per selector. */
function consider(tx: any, dir: "in" | "out") {
  const d = tx?.data;
  if (!d?.data || typeof d.data !== "string" || d.data.length < 10) return;
  const selector = d.data.slice(0, 10).toLowerCase();
  const bytes = (d.data.length - 2) / 2;
  const existing = candidates.get(selector);
  if (existing && existing.bytes >= bytes) return;
  candidates.set(selector, {
    selector,
    to: (d.to ?? "").toLowerCase(),
    chainId: tx.chainId,
    hash: tx.hash,
    bytes,
    data: d.data,
    dir,
  });
}

let continuation: string | undefined;
let scanned = 0;
for (let page = 0; page < 6; page++) {
  const url = new URL("https://api.relay.link/requests/v2");
  url.searchParams.set("limit", "50");
  if (continuation) url.searchParams.set("continuation", continuation);
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) {
    console.error(`page ${page}: HTTP ${res.status}`);
    break;
  }
  const json: any = await res.json();
  const requests: any[] = json.requests ?? [];
  for (const req of requests) {
    scanned++;
    for (const tx of req?.data?.inTxs ?? []) consider(tx, "in");
    for (const tx of req?.data?.outTxs ?? []) consider(tx, "out");
  }
  continuation = json.continuation;
  if (!continuation || requests.length === 0) break;
}

const ranked = [...candidates.values()].sort((a, b) => b.bytes - a.bytes);
console.error(`scanned ${scanned} requests → ${ranked.length} unique selectors`);

const top = ranked.slice(0, 12);
const manifest: any[] = [];
for (let i = 0; i < top.length; i++) {
  const c = top[i]!;
  const file = `scripts/relay-samples/${String(i).padStart(2, "0")}-${c.selector.slice(2)}.txt`;
  await Bun.write(file, c.data);
  manifest.push({ file, selector: c.selector, to: c.to, chainId: c.chainId, bytes: c.bytes, dir: c.dir, hash: c.hash });
}
await Bun.write("scripts/relay-samples/manifest.json", JSON.stringify(manifest, null, 2));
for (const m of manifest) {
  console.log(`${m.file}  ${m.bytes}B  chain=${m.chainId}  to=${m.to}  ${m.dir}`);
}
