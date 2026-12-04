import { parseAbi } from "viem";

export const poolAbi = parseAbi([
  "function reserve0() view returns (uint256)",
  "function reserve1() view returns (uint256)",
  "function getAmountOut(address tokenIn, uint256 amountIn) view returns (uint256)",
  "function swap(address tokenIn, uint256 amountIn, uint256 minOut, address to) returns (uint256)",
]);

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function mint(address to, uint256 amount)",
]);

export const vaultAbi = parseAbi([
  "function trade(address pool, address tokenIn, uint256 amountIn, uint256 minOut, bytes32 decisionHash) returns (uint256 proposalId, bool executed)",
  "function approve(uint256 proposalId)",
  "function reject(uint256 proposalId)",
  "function setPaused(bool paused)",
  "function paused() view returns (bool)",
  "function maxSlippageBps() view returns (uint16)",
  "function cooldown() view returns (uint32)",
  "function lastTradeAt() view returns (uint64)",
  "function limits(address token) view returns (uint256 autoLimit, uint256 hardLimit, uint256 dailyCap)",
  "function spentToday(address token) view returns (uint256)",
  "function proposalCount() view returns (uint256)",
  "function proposals(uint256) view returns (address pool, address tokenIn, uint256 amountIn, uint256 minOut, bytes32 decisionHash, uint64 createdAt, uint8 status)",
  "function statusOf(uint256 proposalId) view returns (uint8)",
  "event TradeExecuted(uint256 indexed proposalId, address indexed pool, address tokenIn, uint256 amountIn, uint256 amountOut, bytes32 indexed decisionHash, bool approvedByOwner)",
  "event TradeQueued(uint256 indexed proposalId, address indexed pool, address tokenIn, uint256 amountIn, uint256 minOut, bytes32 indexed decisionHash)",
  "error NotOwner()",
  "error NotAgent()",
  "error IsPaused()",
  "error PoolNotAllowed(address pool)",
  "error TokenNotAllowed(address token)",
  "error OverHardLimit(uint256 amountIn, uint256 hardLimit)",
  "error DailyCapExceeded(uint256 wouldSpend, uint256 dailyCap)",
  "error SlippageTooLoose(uint256 minOut, uint256 floor)",
  "error CoolingDown(uint256 readyAt)",
  "error NotPending(uint256 proposalId)",
  "error ProposalExpired(uint256 proposalId)",
  "error InsufficientOutput(uint256 amountOut, uint256 minOut)",
]);
