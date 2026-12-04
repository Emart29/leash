// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {LeashPool} from "./LeashPool.sol";

/// @notice Holds the owner's funds and lets an AI agent trade them only inside the owner's rules.
/// A trade up to `autoLimit` runs at once; up to `hardLimit` it waits for the owner; above that,
/// or in a pool, token, slippage or daily budget the owner did not allow, the contract refuses it.
/// Every trade carries the hash of the agent's decision record, published on Hedera Consensus Service.
contract LeashVault {
    using SafeERC20 for IERC20;

    struct Limits {
        uint256 autoLimit; // largest trade the agent may make alone
        uint256 hardLimit; // largest trade the owner may approve
        uint256 dailyCap; // total the agent may spend per UTC day, approved trades included
    }

    enum Status {
        None,
        Pending,
        Executed,
        Rejected,
        Expired
    }

    struct Proposal {
        address pool;
        address tokenIn;
        uint256 amountIn;
        uint256 minOut;
        bytes32 decisionHash;
        uint64 createdAt;
        Status status;
    }

    uint256 public constant PROPOSAL_TTL = 1 days;

    address public immutable owner;
    address public agent;
    bool public paused;
    uint16 public maxSlippageBps;
    uint32 public cooldown;
    uint64 public lastTradeAt;

    mapping(address pool => bool) public allowedPool;
    mapping(address token => Limits) public limits;
    mapping(address token => mapping(uint256 day => uint256)) public spent;
    Proposal[] public proposals;

    event AgentSet(address indexed agent);
    event PoolSet(address indexed pool, bool allowed);
    event LimitsSet(address indexed token, uint256 autoLimit, uint256 hardLimit, uint256 dailyCap);
    event GuardsSet(uint16 maxSlippageBps, uint32 cooldown);
    event Paused(bool paused);
    event TradeExecuted(
        uint256 indexed proposalId,
        address indexed pool,
        address tokenIn,
        uint256 amountIn,
        uint256 amountOut,
        bytes32 indexed decisionHash,
        bool approvedByOwner
    );
    event TradeQueued(
        uint256 indexed proposalId,
        address indexed pool,
        address tokenIn,
        uint256 amountIn,
        uint256 minOut,
        bytes32 indexed decisionHash
    );
    event TradeRejected(uint256 indexed proposalId, bytes32 indexed decisionHash);
    event Withdrawn(address indexed token, uint256 amount);

    error NotOwner();
    error NotAgent();
    error IsPaused();
    error PoolNotAllowed(address pool);
    error TokenNotAllowed(address token);
    error OverHardLimit(uint256 amountIn, uint256 hardLimit);
    error DailyCapExceeded(uint256 wouldSpend, uint256 dailyCap);
    error SlippageTooLoose(uint256 minOut, uint256 floor);
    error CoolingDown(uint256 readyAt);
    error NotPending(uint256 proposalId);
    error ProposalExpired(uint256 proposalId);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address owner_, address agent_, uint16 maxSlippageBps_, uint32 cooldown_) {
        owner = owner_;
        agent = agent_;
        maxSlippageBps = maxSlippageBps_;
        cooldown = cooldown_;
        emit AgentSet(agent_);
        emit GuardsSet(maxSlippageBps_, cooldown_);
    }

    // ---------------------------------------------------------------- agent

    /// @notice The agent's only way to move funds. Runs the trade, queues it for the owner, or reverts.
    /// @return proposalId index of the trade record
    /// @return executed true if the trade ran now, false if it waits for the owner
    function trade(address pool, address tokenIn, uint256 amountIn, uint256 minOut, bytes32 decisionHash)
        external
        returns (uint256 proposalId, bool executed)
    {
        if (msg.sender != agent) revert NotAgent();
        if (paused) revert IsPaused();
        if (block.timestamp < uint256(lastTradeAt) + cooldown) revert CoolingDown(uint256(lastTradeAt) + cooldown);
        Limits memory l = _checkRules(pool, tokenIn, amountIn, minOut);

        proposalId = proposals.length;
        proposals.push(Proposal(pool, tokenIn, amountIn, minOut, decisionHash, uint64(block.timestamp), Status.Pending));
        lastTradeAt = uint64(block.timestamp);

        if (amountIn <= l.autoLimit) {
            _execute(proposalId, false);
            return (proposalId, true);
        }
        emit TradeQueued(proposalId, pool, tokenIn, amountIn, minOut, decisionHash);
        return (proposalId, false);
    }

    // ---------------------------------------------------------------- owner

    /// @notice Approve a queued trade. The rules are checked again at the current price and budget.
    function approve(uint256 proposalId) external onlyOwner {
        Proposal storage p = _pending(proposalId);
        if (paused) revert IsPaused();
        _checkRules(p.pool, p.tokenIn, p.amountIn, p.minOut);
        _execute(proposalId, true);
    }

    function reject(uint256 proposalId) external onlyOwner {
        Proposal storage p = proposals[proposalId];
        if (p.status != Status.Pending) revert NotPending(proposalId);
        p.status = Status.Rejected;
        emit TradeRejected(proposalId, p.decisionHash);
    }

    function setAgent(address agent_) external onlyOwner {
        agent = agent_;
        emit AgentSet(agent_);
    }

    function setPool(address pool, bool allowed) external onlyOwner {
        allowedPool[pool] = allowed;
        emit PoolSet(pool, allowed);
    }

    function setLimits(address token, uint256 autoLimit, uint256 hardLimit, uint256 dailyCap) external onlyOwner {
        limits[token] = Limits(autoLimit, hardLimit, dailyCap);
        emit LimitsSet(token, autoLimit, hardLimit, dailyCap);
    }

    function setGuards(uint16 maxSlippageBps_, uint32 cooldown_) external onlyOwner {
        maxSlippageBps = maxSlippageBps_;
        cooldown = cooldown_;
        emit GuardsSet(maxSlippageBps_, cooldown_);
    }

    /// @notice Kill switch: while paused the agent can do nothing and nothing queued can run.
    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit Paused(paused_);
    }

    function withdraw(address token, uint256 amount) external onlyOwner {
        IERC20(token).safeTransfer(owner, amount);
        emit Withdrawn(token, amount);
    }

    // ---------------------------------------------------------------- views

    function proposalCount() external view returns (uint256) {
        return proposals.length;
    }

    /// @notice A proposal's status, reading a pending one past its time-to-live as Expired.
    function statusOf(uint256 proposalId) external view returns (Status) {
        Proposal storage p = proposals[proposalId];
        if (p.status == Status.Pending && block.timestamp > uint256(p.createdAt) + PROPOSAL_TTL) return Status.Expired;
        return p.status;
    }

    function spentToday(address token) external view returns (uint256) {
        return spent[token][block.timestamp / 1 days];
    }

    // ---------------------------------------------------------------- internal

    function _checkRules(address pool, address tokenIn, uint256 amountIn, uint256 minOut)
        private
        view
        returns (Limits memory l)
    {
        if (!allowedPool[pool]) revert PoolNotAllowed(pool);
        l = limits[tokenIn];
        if (l.hardLimit == 0) revert TokenNotAllowed(tokenIn);
        if (amountIn > l.hardLimit) revert OverHardLimit(amountIn, l.hardLimit);
        uint256 wouldSpend = spent[tokenIn][block.timestamp / 1 days] + amountIn;
        if (wouldSpend > l.dailyCap) revert DailyCapExceeded(wouldSpend, l.dailyCap);
        uint256 floor = (LeashPool(pool).getAmountOut(tokenIn, amountIn) * (10_000 - maxSlippageBps)) / 10_000;
        if (minOut < floor) revert SlippageTooLoose(minOut, floor);
    }

    function _execute(uint256 proposalId, bool approvedByOwner) private {
        Proposal storage p = proposals[proposalId];
        p.status = Status.Executed;
        spent[p.tokenIn][block.timestamp / 1 days] += p.amountIn;
        IERC20(p.tokenIn).forceApprove(p.pool, p.amountIn);
        uint256 out = LeashPool(p.pool).swap(p.tokenIn, p.amountIn, p.minOut, address(this));
        emit TradeExecuted(proposalId, p.pool, p.tokenIn, p.amountIn, out, p.decisionHash, approvedByOwner);
    }

    function _pending(uint256 proposalId) private view returns (Proposal storage p) {
        p = proposals[proposalId];
        if (p.status != Status.Pending) revert NotPending(proposalId);
        if (block.timestamp > uint256(p.createdAt) + PROPOSAL_TTL) revert ProposalExpired(proposalId);
    }
}
