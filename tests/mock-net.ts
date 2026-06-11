/**
 * Deterministic fetch router for unit tests — answers the signature databases,
 * Relay prices, Sourcify/Etherscan, and JSON-RPC token metadata reads so the
 * whole suite runs offline.
 */
import { encodeAbiParameters } from "viem";

export const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
export const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
export const NOT_A_TOKEN = "0x1111111111111111111111111111111111111111";

interface MockState {
  /** every request rejects (simulates being offline) */
  offline: boolean;
  /** HTTP status override for all responses */
  status: number | null;
  openchain: Record<string, { name: string }[] | null>;
  fourbyte: Record<string, { id: number; text_signature: string }[] | null>;
  prices: Record<string, number>;
  tokens: Record<string, { symbol: string; decimals: number; name?: string }>;
  sourcifyAbi: unknown;
  etherscanAbi: unknown;
  log: string[];
}

/** Fresh canned dataset (reapplied before every test). */
function defaults(): MockState {
  return {
    offline: false,
    status: null,
    openchain: {
      "0x1249c58b": [{ name: "mint()" }],
      "0x26da7d88": [{ name: "execute4337Ops((address,uint256,bytes)[])" }],
    },
    // all three are genuine 4byte.directory entries colliding on 0xa9059cbb
    fourbyte: {
      "0xa9059cbb": [
        { id: 31780, text_signature: "many_msg_babbage(bytes1)" },
        { id: 145, text_signature: "transfer(address,uint256)" },
        { id: 1067577, text_signature: "func_2093253501(bytes)" },
      ],
    },
    prices: {
      [`1:${USDC}`]: 1.0,
      [`1:${WETH}`]: 2500,
      "1:0x0000000000000000000000000000000000000000": 2500,
    },
    tokens: {
      [`1:${USDC}`]: { symbol: "USDC", decimals: 6, name: "USD Coin" },
      [`1:${WETH}`]: { symbol: "WETH", decimals: 18, name: "Wrapped Ether" },
    },
    sourcifyAbi: null,
    etherscanAbi: null,
    log: [],
  };
}

export const mockNet: MockState = defaults();

/** Reset the mock to its canned defaults. */
export function resetMockNet(): void {
  Object.assign(mockNet, defaults());
}

/** Build a JSON Response. */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const SELECTOR_SYMBOL = "0x95d89b41";
const SELECTOR_DECIMALS = "0x313ce567";
const SELECTOR_NAME = "0x06fdde03";

/** Answer an eth_call for ERC-20 metadata from the canned token registry. */
function answerEthCall(chainId: number, to: string, data: string): unknown {
  const token = mockNet.tokens[`${chainId}:${to.toLowerCase()}`];
  if (!token) return { error: { code: 3, message: "execution reverted" } };
  if (data.startsWith(SELECTOR_DECIMALS)) {
    if (token.decimals < 0) return { error: { code: 3, message: "execution reverted" } };
    return { result: encodeAbiParameters([{ type: "uint8" }], [token.decimals]) };
  }
  if (data.startsWith(SELECTOR_SYMBOL)) {
    return { result: encodeAbiParameters([{ type: "string" }], [token.symbol]) };
  }
  if (data.startsWith(SELECTOR_NAME)) {
    if (token.name === undefined) return { error: { code: 3, message: "execution reverted" } };
    return { result: encodeAbiParameters([{ type: "string" }], [token.name]) };
  }
  return { error: { code: -32601, message: "unsupported call" } };
}

/** chainId inferred from the RPC host used by tokens.ts overrides. */
function chainIdForRpcUrl(url: string): number {
  if (url.includes("sepolia")) return 11155111;
  if (url.includes("base")) return 8453;
  return 1;
}

/** The fetch replacement installed by tests/setup.ts. */
export async function mockFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  mockNet.log.push(url);
  if (mockNet.offline) throw new Error("network unreachable (mock offline)");
  if (mockNet.status !== null) return json({ error: "forced status" }, mockNet.status);

  if (url.startsWith("https://api.openchain.xyz/")) {
    const selector = new URL(url).searchParams.get("function") ?? "";
    const entries = mockNet.openchain[selector];
    // explicit null = serve a malformed body (no result envelope)
    if (entries === null) return json({});
    return json({ result: { function: { [selector]: entries ?? [] } } });
  }
  if (url.startsWith("https://www.4byte.directory/")) {
    const selector = new URL(url).searchParams.get("hex_signature") ?? "";
    const entries = mockNet.fourbyte[selector];
    if (entries === null) return json({});
    return json({ results: entries ?? [] });
  }
  if (url.startsWith("https://api.relay.link/currencies/token/price")) {
    const u = new URL(url);
    const key = `${u.searchParams.get("chainId")}:${u.searchParams.get("address")?.toLowerCase()}`;
    const price = mockNet.prices[key];
    return price === undefined ? json({ error: "unknown token" }, 400) : json({ price });
  }
  if (url.startsWith("https://sourcify.dev/")) {
    return mockNet.sourcifyAbi
      ? json({ abi: mockNet.sourcifyAbi })
      : json({ error: "not found" }, 404);
  }
  if (url.startsWith("https://api.etherscan.io/")) {
    if (!mockNet.etherscanAbi) return json({ status: "0", result: "Contract source code not verified" });
    // string passthrough lets tests serve malformed JSON
    const result =
      typeof mockNet.etherscanAbi === "string" ? mockNet.etherscanAbi : JSON.stringify(mockNet.etherscanAbi);
    return json({ status: "1", result });
  }

  // anything else with a JSON-RPC body is a chain RPC (token metadata reads)
  const body = typeof init?.body === "string" ? init.body : "";
  if (body.includes('"jsonrpc"')) {
    const req = JSON.parse(body);
    if (req.method === "eth_call") {
      const { to, data } = req.params[0];
      const answer = answerEthCall(chainIdForRpcUrl(url), to, data);
      return json({ jsonrpc: "2.0", id: req.id, ...(answer as object) });
    }
    return json({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "nope" } });
  }

  throw new Error(`mock-net: unhandled URL ${url}`);
}
