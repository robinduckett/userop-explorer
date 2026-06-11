# calldata — universal EVM calldata decoder (TUI + CLI)

A terminal version of the [swiss-knife calldata decoder](https://calldata.swiss-knife.xyz/decoder):
paste any Ethereum calldata and get a fully decoded, navigable tree — including recursive
descent into nested calls (multicalls, Safe transactions, ERC-4337 user operations, swap
routers…), token metadata, and USD values.

Built with [Bun](https://bun.sh), TypeScript, [viem](https://viem.sh) and
[OpenTUI](https://github.com/sst/opentui) (React).

## Usage

```sh
bun install

bun start                 # interactive TUI — paste calldata, press enter
bun start 0xa9059cbb…     # one-shot decode
echo 0xa9059cbb… | bun start
```

### TUI keys

| key | action |
|---|---|
| `tab` | cycle focus: calldata input → target input → tree |
| `↑↓` / `jk` | move selection |
| `enter` / `space` | collapse / expand the selected branch |
| `←` | collapse, or jump to parent |
| `→` | expand |
| `e` / `c` | expand all / collapse all |
| `pgup/pgdn`, `home/end`, `g/G` | paging and jumps |
| mouse wheel / click | scroll the tree, select a row |
| `i` | back to the calldata input |
| `q` / `esc` | quit |

The optional **target** field (`0xaddress:chainId`, or just `:chainId`) tells the decoder
which contract the calldata is sent to — enabling token symbols, decimals, and USD values
for top-level calls. Nested calls derive their targets automatically from the data
(Safe `to`, multicall `target`, UserOp `sender`, `executeBatch` pairs…).

### One-shot options

| flag | effect |
|---|---|
| `--json` | print the decode tree as JSON |
| `--full` | never truncate long hex values |
| `--no-color` | plain output |
| `--no-enrich` | skip token metadata + USD lookups |
| `--address 0x… --chain 1` | target contract: verified ABI (Sourcify/Etherscan) + token context |

## How decoding works

For each call (top-level and nested), candidate signatures are tried and the best match
wins (an exact re-encode of the input ranks highest):

1. **Verified ABI** — Sourcify / Etherscan, when `--address` is given
2. **Bundled signatures** — curated list of common contracts (ERC-20/721/1155/4626, WETH,
   Uniswap V2/V3/Universal Router, Permit2, Safe, ERC-4337 EntryPoint v0.6/v0.7, smart
   accounts, Multicall3, 1inch, 0x…) — these carry param names for nicer output
3. **[openchain.xyz](https://openchain.xyz/signatures)** signature database (spam-filtered)
4. **[4byte.directory](https://www.4byte.directory)** (oldest entry first)
5. **Shape guessing** — when no signature matches, parameter types are inferred from the
   ABI encoding itself (`@openchainxyz/abi-guesser`, same as swiss-knife)
6. **Raw word dump** — last resort: 32-byte words with offsets

The signature databases are always queried (in parallel); bundled signatures just rank
higher when both decode the same data. Every `bytes` parameter that looks like calldata
is decoded recursively the same way.

### Enrichment

After decoding, the tree is annotated best-effort:

- **Token metadata** — `symbol`/`decimals`/`name` read on-chain via public RPCs
  (publicnode with viem chain defaults as fallback), for call targets and params named
  `token/tokenIn/tokenOut/srcToken/dstToken/asset…`, including both ends of swap paths
- **USD values** — spot prices from the open [Relay.link](https://docs.relay.link) API
  (`/currencies/token/price`), applied to paired amounts (`amountIn` ↔ `tokenIn`,
  ERC-20 `amount` ↔ call target, native `value` in `(to, value, data)` shapes,
  `WRAP_ETH` amounts…)
- Failures (unknown chain, dead RPC, unlisted token) simply leave values un-annotated

### Special handling

- **ERC-4337**: packed v0.7 fields (`initCode`, `paymasterAndData`, `accountGasLimits`,
  `gasFees`) unpacked into factory/paymaster/gas components; UserOp `callData` descends
  into the account's `execute`/`executeBatch` with the sender as target
- **Safe**: `execTransaction` payloads and packed `multiSend` batches
- **Uniswap Universal Router**: `execute` command bytes decoded into the named command
  plan (V3_SWAP_EXACT_IN, PERMIT2_PERMIT, WRAP_ETH…), packed V3 paths
  (`WETH –0.05%→ USDC`), nested sub-plans
- **Value hints**: checksummed addresses with well-known labels, `max uint256`,
  unix-timestamp deadlines

## Development

```sh
bun run lint           # eslint (typescript-eslint + enforced jsdoc on every function)
bun run typecheck      # tsc --noEmit
bun run test           # vitest — fully offline (network is mocked in tests/mock-net.ts)
bun run test:coverage  # coverage report (html + lcov); 100% thresholds enforced
```

Unit coverage is held at **100% lines / statements / branches / functions** for the
decoder library and tree model (`src/lib/**`, `src/tui/tree.ts`); the interactive view
and process entry are exercised by the ConPTY e2e instead.

CI (GitHub Actions): [ci.yml](.github/workflows/ci.yml) runs lint + typecheck + coverage
on every push/PR; [e2e.yml](.github/workflows/e2e.yml) drives the real TUI in a Windows
ConPTY (paste → decode → navigate → collapse → quit); [release.yml](.github/workflows/release.yml)
compiles standalone binaries (`bun build --compile`) for Linux/macOS/Windows and attaches
them when a GitHub release is published.

`scripts/find-sample-tx.ts` grabs a recent mainnet tx to the Universal Router / EntryPoint
for end-to-end testing; `scripts/drive-tui.py` drives the TUI in a real ConPTY (Windows,
needs `pywinpty`) and exercises paste → decode → navigate → collapse → quit.
`scripts/relay-hunt.ts` trawls recent [Relay.link](https://relay.link/transactions)
cross-chain requests for complex public calldata and saves the gnarliest unique-selector
samples to `scripts/relay-samples/`; `scripts/wild-hunt.ts` does the same by scanning
recent mainnet/Base/Arbitrum blocks for big payloads to notoriously complex protocols
(Seaport, CoW, Universal Router, aggregators) into `scripts/wild-samples/`.
`scripts/relay-eval.ts [manifest.json] [--verbose] [--only=NN-]` decodes a sample set
and grades how much of each tree resolved vs fell back to guessing.
