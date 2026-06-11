import { toFunctionSelector } from "viem";

/**
 * Curated signatures for very common contracts. Param names give much nicer
 * output than the name-less canonical signatures the public databases return,
 * and matching here also works fully offline.
 *
 * Selectors are computed at startup (never hand-typed).
 */
const KNOWN_SIGNATURES: string[] = [
  // ── ERC-20 ────────────────────────────────────────────────────────────────
  "function transfer(address to, uint256 amount)",
  "function transferFrom(address from, address to, uint256 amount)",
  "function approve(address spender, uint256 amount)",
  "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function mint(address to, uint256 amount)",
  "function burn(uint256 amount)",
  "function burn(address from, uint256 amount)",
  "function increaseAllowance(address spender, uint256 addedValue)",
  "function decreaseAllowance(address spender, uint256 subtractedValue)",

  // ── WETH ──────────────────────────────────────────────────────────────────
  "function deposit()",
  "function withdraw(uint256 wad)",

  // ── ERC-721 ───────────────────────────────────────────────────────────────
  "function safeTransferFrom(address from, address to, uint256 tokenId)",
  "function safeTransferFrom(address from, address to, uint256 tokenId, bytes data)",
  "function setApprovalForAll(address operator, bool approved)",

  // ── ERC-1155 ──────────────────────────────────────────────────────────────
  "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
  "function safeBatchTransferFrom(address from, address to, uint256[] ids, uint256[] amounts, bytes data)",

  // ── ERC-4626 vaults ───────────────────────────────────────────────────────
  "function deposit(uint256 assets, address receiver)",
  "function mint(uint256 shares, address receiver)",
  "function withdraw(uint256 assets, address receiver, address owner)",
  "function redeem(uint256 shares, address receiver, address owner)",

  // ── Uniswap V2 router ─────────────────────────────────────────────────────
  "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
  "function swapTokensForExactTokens(uint256 amountOut, uint256 amountInMax, address[] path, address to, uint256 deadline)",
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline)",
  "function swapTokensForExactETH(uint256 amountOut, uint256 amountInMax, address[] path, address to, uint256 deadline)",
  "function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
  "function swapETHForExactTokens(uint256 amountOut, address[] path, address to, uint256 deadline)",
  "function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
  "function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline)",
  "function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
  "function addLiquidity(address tokenA, address tokenB, uint256 amountADesired, uint256 amountBDesired, uint256 amountAMin, uint256 amountBMin, address to, uint256 deadline)",
  "function removeLiquidity(address tokenA, address tokenB, uint256 liquidity, uint256 amountAMin, uint256 amountBMin, address to, uint256 deadline)",

  // ── Uniswap V3 SwapRouter (with deadline) ────────────────────────────────
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params)",
  "function exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params)",
  "function exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params)",
  "function exactOutput((bytes path, address recipient, uint256 deadline, uint256 amountOut, uint256 amountInMaximum) params)",
  // ── Uniswap SwapRouter02 (no deadline) ───────────────────────────────────
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params)",
  "function exactInput((bytes path, address recipient, uint256 amountIn, uint256 amountOutMinimum) params)",
  "function exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params)",
  "function exactOutput((bytes path, address recipient, uint256 amountOut, uint256 amountInMaximum) params)",
  "function multicall(bytes[] data)",
  "function multicall(uint256 deadline, bytes[] data)",
  "function multicall(bytes32 previousBlockhash, bytes[] data)",
  "function unwrapWETH9(uint256 amountMinimum, address recipient)",
  "function refundETH()",
  "function sweepToken(address token, uint256 amountMinimum, address recipient)",
  "function selfPermit(address token, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function selfPermitAllowed(address token, uint256 nonce, uint256 expiry, uint8 v, bytes32 r, bytes32 s)",

  // ── Uniswap Universal Router ─────────────────────────────────────────────
  "function execute(bytes commands, bytes[] inputs)",
  "function execute(bytes commands, bytes[] inputs, uint256 deadline)",

  // ── Permit2 ──────────────────────────────────────────────────────────────
  "function permit(address owner, ((address token, uint160 amount, uint48 expiration, uint48 nonce) details, address spender, uint256 sigDeadline) permitSingle, bytes signature)",
  "function permitTransferFrom(((address token, uint256 amount) permitted, uint256 nonce, uint256 deadline) permit, (address to, uint256 requestedAmount) transferDetails, address owner, bytes signature)",
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",

  // ── Safe (Gnosis Safe) ───────────────────────────────────────────────────
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures)",
  "function multiSend(bytes transactions)",
  "function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)",
  "function execTransactionFromModule(address to, uint256 value, bytes data, uint8 operation)",

  // ── ERC-4337 EntryPoint v0.6 ─────────────────────────────────────────────
  "function handleOps((address sender, uint256 nonce, bytes initCode, bytes callData, uint256 callGasLimit, uint256 verificationGasLimit, uint256 preVerificationGas, uint256 maxFeePerGas, uint256 maxPriorityFeePerGas, bytes paymasterAndData, bytes signature)[] ops, address beneficiary)",
  // ── ERC-4337 EntryPoint v0.7/v0.8 (PackedUserOperation) ──────────────────
  "function handleOps((address sender, uint256 nonce, bytes initCode, bytes callData, bytes32 accountGasLimits, uint256 preVerificationGas, bytes32 gasFees, bytes paymasterAndData, bytes signature)[] ops, address beneficiary)",

  // ── Smart accounts (4337 wallets) ────────────────────────────────────────
  "function execute(address dest, uint256 value, bytes func)",
  "function execute(address to, uint256 value, bytes data, uint8 operation)",
  "function executeBatch(address[] dest, bytes[] func)",
  "function executeBatch(address[] dest, uint256[] value, bytes[] func)",
  "function executeBatch((address target, uint256 value, bytes data)[] calls)",
  "function execute(bytes32 mode, bytes executionData)", // ERC-7821
  "function executeUserOp(address to, uint256 value, bytes data, uint8 operation)",
  "function createAccount(address owner, uint256 salt)",

  // ── Multicall3 ───────────────────────────────────────────────────────────
  "function aggregate((address target, bytes callData)[] calls)",
  "function tryAggregate(bool requireSuccess, (address target, bytes callData)[] calls)",
  "function aggregate3((address target, bool allowFailure, bytes callData)[] calls)",
  "function aggregate3Value((address target, bool allowFailure, uint256 value, bytes callData)[] calls)",

  // ── 1inch AggregationRouter ──────────────────────────────────────────────
  "function swap(address executor, (address srcToken, address dstToken, address srcReceiver, address dstReceiver, uint256 amount, uint256 minReturnAmount, uint256 flags) desc, bytes permit, bytes data)", // v5
  "function swap(address executor, (address srcToken, address dstToken, address srcReceiver, address dstReceiver, uint256 amount, uint256 minReturnAmount, uint256 flags) desc, bytes data)", // v6

  // ── 0x Exchange Proxy ────────────────────────────────────────────────────
  "function transformERC20(address inputToken, address outputToken, uint256 inputTokenAmount, uint256 minOutputTokenAmount, (uint32 deploymentNonce, bytes data)[] transformations)",

  // ── Other aggregator routers (Relay swap sources) ────────────────────────
  "function processRoute(address tokenIn, uint256 amountIn, address tokenOut, uint256 amountOutMin, address to, bytes route)", // Sushi RouteProcessor
  "function swapCompact()", // Odos v2 — args are packed raw calldata, shown as trailing data

  // ── Misc / governance / proxies ──────────────────────────────────────────
  "function upgradeTo(address newImplementation)",
  "function upgradeToAndCall(address newImplementation, bytes data)",
  "function transferOwnership(address newOwner)",
  "function delegate(address delegatee)",
  "function claim(uint256 index, address account, uint256 amount, bytes32[] merkleProof)",
];

let knownMap: Map<string, string[]> | null = null;

/** selector (0x…) → human-readable signatures (with `function ` prefix). */
export function knownSignatures(): Map<string, string[]> {
  if (knownMap) return knownMap;
  knownMap = new Map();
  for (const sig of KNOWN_SIGNATURES) {
    const selector = toFunctionSelector(sig);
    const list = knownMap.get(selector) ?? [];
    list.push(sig);
    knownMap.set(selector, list);
  }
  return knownMap;
}

/** Well-known addresses → label, for display hints. Lowercase keys. */
export const KNOWN_ADDRESSES: Record<string, string> = {
  "0x0000000000000000000000000000000000000000": "zero address",
  "0x000000000022d473030f116ddee9f6b43ac78ba3": "Permit2",
  "0x5ff137d4b0fdcd49dca30c7cf57e578a026d2789": "EntryPoint v0.6",
  "0x0000000071727de22e5e9d8baf0edac6f37da032": "EntryPoint v0.7",
  "0x4337084d9e255ff0702461cf8895ce9e3b5ff108": "EntryPoint v0.8",
  "0xca11bde05977b3631167028862be2a173976ca11": "Multicall3",
  "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2": "WETH (mainnet)",
  "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": "USDC (mainnet)",
  "0xdac17f958d2ee523a2206206994597c13d831ec7": "USDT (mainnet)",
  "0x6b175474e89094c44da98b954eedeac495271d0f": "DAI (mainnet)",
  "0x7a250d5630b4cf539739df2c5dacb4c659f2488d": "Uniswap V2 Router02",
  "0xe592427a0aece92de3edee1f18e0157c05861564": "Uniswap V3 SwapRouter",
  "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45": "Uniswap SwapRouter02",
  "0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad": "Uniswap Universal Router",
  "0x66a9893cc07d91d95644aedd05d03f95e1dba8af": "Uniswap Universal Router v2",
  "0x6131b5fae19ea4f9d964eac0408e4408b66337b5": "KyberSwap MetaAggregationRouter v2",
  "0xcf5540fffcdc3d510b18bfca6d2b9987b0772559": "Odos Router v2",
  "0x6352a56caadc4f1e25cd6c75970fa768a3304e64": "OpenOcean Exchange v2",
  "0x13f4ea83d0bd40e75c8222255bc855a974568dd4": "PancakeSwap Smart Router",
  "0x1111111254eeb25477b68fb85ed929f73a960582": "1inch AggregationRouter v5",
  "0x111111125421ca6dc452d289314280a0f8842a65": "1inch AggregationRouter v6",
  "0xdef1c0ded9bec7f1a1670819833240f027b25eff": "0x Exchange Proxy",
  "0x40a2accbd92bca938b02010e17a5b8929b49130d": "Safe MultiSendCallOnly v1.3",
  "0x9641d764fc13c8b624c04430c7356c1c7c8102e2": "Safe MultiSendCallOnly v1.4.1",
};
