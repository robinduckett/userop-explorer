#!/usr/bin/env bun
import { decodeCalldata, type DecodeOptions } from "./lib/decode.ts";
import { renderCall, toJson } from "./lib/format.ts";
import { fetchVerifiedAbi } from "./lib/verified.ts";
import { CalldataInputError } from "./lib/types.ts";

const HELP = `userop-explorer — universal EVM calldata decoder (TUI + CLI)

usage:
  userop-explorer                   interactive TUI (paste calldata)
  userop-explorer <hex>             decode once and print
  echo <hex> | userop-explorer      decode from stdin

options:
  --json                output the decode tree as JSON
  --full                never truncate long hex values
  --no-color            plain output
  --no-enrich           skip token metadata + USD value lookups
  --address <0x…>       target contract — enables verified ABI + token context
  --chain <id>          chain id for lookups (default 1)
  -h, --help            show this help

environment:
  ETHERSCAN_API_KEY     enables Etherscan fallback for --address ABI lookups`;

interface CliArgs {
  data?: string;
  json: boolean;
  full: boolean;
  color: boolean;
  enrich: boolean;
  address?: string;
  chain: number;
  help: boolean;
}

/** Parse CLI flags (no dependency — the surface is tiny). */
function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { json: false, full: false, color: true, enrich: true, chain: 1, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--json") args.json = true;
    else if (a === "--full") args.full = true;
    else if (a === "--no-color") args.color = false;
    else if (a === "--no-enrich") args.enrich = false;
    else if (a === "--address") args.address = argv[++i];
    else if (a === "--chain") args.chain = Number(argv[++i]);
    else if (a === "-h" || a === "--help") args.help = true;
    else if (!a.startsWith("-") && !args.data) args.data = a;
    else {
      console.error(`unknown option: ${a}`);
      process.exit(2);
    }
  }
  return args;
}

/** Read all of stdin (piped calldata). */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** Entry point: one-shot decode for args/stdin, OpenTUI app otherwise. */
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }

  let data = args.data;
  if (!data && !process.stdin.isTTY) {
    const piped = (await readStdin()).trim();
    if (piped) data = piped;
  }

  // one-shot mode
  if (data) {
    const opts: DecodeOptions = {
      enrich: args.enrich,
      chainId: args.chain,
      target: args.address,
    };
    if (args.address) {
      const verified = await fetchVerifiedAbi(args.address, args.chain);
      if (verified) {
        opts.abi = verified.abi;
        if (!args.json) console.error(`(using verified ABI from ${verified.provider})`);
      } else if (!args.json) {
        console.error("(no verified ABI found — falling back to signature databases)");
      }
    }
    try {
      const call = await decodeCalldata(data, opts);
      if (args.json) console.log(toJson(call));
      else for (const line of renderCall(call, { color: args.color, full: args.full })) console.log(line);
      process.exit(call.error ? 1 : 0);
    } catch (err) {
      if (err instanceof CalldataInputError) {
        console.error(`✗ ${err.message}`);
        process.exit(2);
      }
      throw err;
    }
  }

  // interactive TUI
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error("No calldata provided and not running in a terminal.\n");
    console.error(HELP);
    process.exit(2);
  }
  const [{ createCliRenderer }, { createRoot }, { default: App }] = await Promise.all([
    import("@opentui/core"),
    import("@opentui/react"),
    import("./tui/App.tsx"),
  ]);
  const renderer = await createCliRenderer({ exitOnCtrlC: true });
  createRoot(renderer).render(<App defaultTarget={args.address} defaultChainId={args.chain} />);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
