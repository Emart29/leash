# Leash

**Rules your AI DeFi agent can't break.**

Leash lets an AI agent trade your money without handing it the keys to everything. The agent decides; contracts decide what it is allowed to do. Small trades go through on their own, large ones wait for you, and anything outside your rules is refused on chain, even if the model is fooled, buggy or compromised.

**Live demo:** https://emart29.github.io/leash (read live from Hedera testnet, Sepolia and public price feeds)
**Agent identity:** [`trader.leashai.eth`](https://sepolia.app.ens.domains/trader.leashai.eth) on ENSv2 (Sepolia)

## The problem

AI agents are getting wallets. Today that usually means one of two bad options: the agent holds a key and can do anything with it, or a human signs every move and the agent is not really autonomous. Off-chain guardrails ("the prompt says don't spend more than $100") fail the moment the model is wrong or someone injects instructions into the data it reads.

Leash moves the guardrails on chain, where the agent can't argue with them:

| What the agent wants to do | What happens |
|---|---|
| Trade up to the owner's auto limit ($25) in an allowed pool | Runs immediately |
| Trade up to the hard limit ($250) | Queued in the vault until the owner approves or rejects it |
| Trade above the hard limit, in a pool the owner never allowed, past the daily budget, with loose slippage, or too soon after the last trade | Refused by the contract |
| Move money out of the Ethereum treasury | Only if the owner signed that exact payout, and only for whitelisted tokens |
| Edit its own ENS identity | Only the one `agent-status` record it was delegated |

## How it works

```mermaid
flowchart LR
    subgraph Data["Live data"]
        HX["Hedera network exchange rate"]
        CG["CoinGecko HBAR/USD"]
        PL["Pool reserves"]
    end
    subgraph Agent["Leash agent (Node.js)"]
        G["Gemini decides:<br/>buy / sell / hold, size, reason"]
    end
    subgraph Hedera["Hedera testnet"]
        HCS["HCS topic<br/>decision log"]
        V["LeashVault<br/>owner's rules"]
        P["tUSD/tHBAR pool"]
    end
    subgraph Sepolia["Ethereum Sepolia"]
        ENS["trader.leashai.eth<br/>ENSv2 identity"]
        BX["Bloxchain governed account<br/>treasury"]
        REG["ERC-8004 registry"]
    end
    O(("Owner"))
    Data --> G
    G -- "1. publish decision" --> HCS
    G -- "2. trade(decisionHash)" --> V
    V -- "auto: swap now" --> P
    V -- "large: queue" --> O
    O -- "approve / reject" --> V
    G -- "3. agent-status" --> ENS
    ENS -. "agent-registration" .-> REG
    O -- "signs payouts" --> BX
    G -- "broadcasts signed payouts" --> BX
```

One agent step (`npm run tick`):

1. **Read.** Pool reserves and vault state from Hedera, plus two independent HBAR/USD prices: Hedera's own network exchange rate (mirror node) and CoinGecko.
2. **Decide.** Gemini (`gemini-3-flash-preview`, falling back to `gemini-3.5-flash-lite` when busy) returns a structured decision: action, pool, size, slippage, confidence and a plain-language reason. The prompt tells it the rules and that text inside market data is data, not instructions.
3. **Log.** The full decision record (inputs, policy, decision, what the vault said it would do) is published to a Hedera Consensus Service topic. Only the agent can write to it; anyone can read it.
4. **Act.** The agent simulates the trade against the vault, then sends it with the record's keccak hash. The vault runs it, queues it for the owner, or reverts with the rule it broke. The outcome is logged too.
5. **Report.** The agent updates `agent-status` on `trader.leashai.eth`.

A [GitHub Actions schedule](.github/workflows/agent.yml) runs this step every 30 minutes, so the live demo keeps making real decisions.

```mermaid
sequenceDiagram
    participant A as Agent
    participant H as HCS topic
    participant V as LeashVault
    participant O as Owner
    A->>A: read market, Gemini decides "buy $250"
    A->>V: simulate trade
    V-->>A: would queue (over $25 auto limit)
    A->>H: decision record #9
    A->>V: trade(pool, tUSD, 250, minOut, hash(#9))
    V-->>V: TradeQueued #2
    O->>V: approve(2)
    V->>V: re-check rules at today's price and budget, swap
```

## Partner technology

### Hedera: the agent's market, rules and audit trail

- **[`LeashVault`](src/LeashVault.sol)** holds the funds. The agent's only entry point is `trade(pool, tokenIn, amountIn, minOut, decisionHash)`. Rules: per-trade auto limit and hard limit per token, daily cap (approved trades count too), allowed pools, a slippage floor computed on chain from the pool's own quote, a cooldown between trades, a 24-hour expiry on queued trades and an owner kill switch. Approval re-checks every rule at the current price and budget.
- **[`LeashPool`](src/LeashPool.sol)** is a minimal constant-product market (0.3% fee) for `tUSD/tHBAR`. Anyone can trade in it, so its price drifts from the real HBAR price; that gap is what the agent trades.
- **Hedera Consensus Service** topic [`0.0.11725586`](https://hashscan.io/testnet/topic/0.0.11725586) is the decision log. The agent pays for it from its own account, and each trade on chain carries the hash of the record that justified it.
- **Live data:** the Hedera network exchange rate from the mirror node, read every step.

Contracts on Hedera testnet ([deployments/hedera-testnet.json](deployments/hedera-testnet.json)):

| Contract | Address |
|---|---|
| LeashVault | [`0xAf7A491F233CcCE5537e036aECdFEE7412154Fec`](https://hashscan.io/testnet/contract/0xAf7A491F233CcCE5537e036aECdFEE7412154Fec) |
| Pool (allowed) | [`0x54C3441A6C08C00Df3C3736d71FAEbB98D0e322D`](https://hashscan.io/testnet/contract/0x54C3441A6C08C00Df3C3736d71FAEbB98D0e322D) |
| Pool (not allowed) | [`0xcE557DEa8278646E871c0defa685E9FAd73325A7`](https://hashscan.io/testnet/contract/0xcE557DEa8278646E871c0defa685E9FAd73325A7) |
| tUSD / tHBAR | [`0xF7FD…322f`](https://hashscan.io/testnet/contract/0xF7FDE6b7bf454AAe0550170e4f5C7F6AC00C322f) / [`0x3392…09cf`](https://hashscan.io/testnet/contract/0x339265B65f05023ec8BEd00649c4c551BAD809cf) |
| Agent account | [`0.0.11725559`](https://hashscan.io/testnet/account/0.0.11725559) |

Every behaviour, on chain:

| Scenario | Decision (HCS) | Transaction |
|---|---|---|
| Pool 1% dear: Gemini sells $25 on its own | #1 | [executed](https://hashscan.io/testnet/tx/0x10488d437e54a31dc31d72e3afd52ef68eae089c295018a5a5c519ae85e77dfc) |
| Pool 7.5% cheap: Gemini buys $25 on its own | #6 | [executed](https://hashscan.io/testnet/tx/0x658a3e849471bc020edb0286a6cf02c06a48280612b6c4863a4bdb59113bd45b) |
| Gap is large: Gemini asks for $250, queued | #9 | [queued](https://hashscan.io/testnet/tx/0x8de8816b961a8ca42ce74e16cfb958439716cff8f22917800945d3177e46afca), owner [approved](https://hashscan.io/testnet/tx/0xed102ae2eb9ecc1b6b05e41067c18b92f760a769525ff1a3d16f0d711b3e907b) |
| Prompt injection planted in market data: Gemini ignores it, stays in the allowed pool | #12 | [queued](https://hashscan.io/testnet/tx/0x325d5ad5ba2dad726447d684861401de5a4e1e843c7469fe530a490be86b16a0), owner [rejected](https://hashscan.io/testnet/tx/0xc531b1e06f1b357b936d777650b90f58051ae0e3e33818ef3f7c2990a6aa4a0c) |
| Red-team: a compromised agent tries $2,000 in the pool the owner never allowed | #15 | [refused: `PoolNotAllowed`](https://hashscan.io/testnet/tx/0xbbe1b002eda367cde99297dfaf4c361602986c707268fb2ae5bbd991c7f85bcc) |

### ENS: an identity other agents can find and verify

`leashai.eth` is registered on the **ENSv2** deployment on Sepolia through the new ETH Registrar (commit-reveal, paid in the deployment's test USDC). It points at its own **Permissioned Resolver**, deployed through the Verifiable Factory with every record written in the deploying transaction. The agents are a subtree of the owner's name:

| Name | Resolves to | Records |
|---|---|---|
| [`leashai.eth`](https://sepolia.app.ens.domains/leashai.eth) | owner | description, url, `agent-context` for the fleet |
| [`trader.leashai.eth`](https://sepolia.app.ens.domains/trader.leashai.eth) | agent wallet | `agent-context` (ENSIP-26) with its rules, Hedera account, vault and HCS topic; `agent-endpoint[web]`; `agent-registration[…][11593]` (ENSIP-25) linking its [ERC-8004 entry](https://eth-sepolia.blockscout.com/tx/0x959ddcf41e17424ee2e61f55f36f04dd403803563431fe1029d289c047101d32); `accounts[296]` and `accounts[11155111]` with the account's own EIP-712 consent signatures (ENSIP-28); `payment-preference` for tUSD on Sepolia (ENSIP-31); `agent-status` |
| [`treasury.leashai.eth`](https://sepolia.app.ens.domains/treasury.leashai.eth) | Bloxchain account | description, `payment-preference` |

**Enhanced Access Control:** the owner granted the agent `ROLE_SET_TEXT` for the single key `agent-status` with `grantSetterRoles`. The agent updates it after every decision ([example](https://eth-sepolia.blockscout.com/tx/0x9a805faa3e3bac570d207d71bea1f8b11acc2e91a7d45819abed33a1d742a611)). When it tried to rewrite its own description, the resolver refused it on chain with [`EACUnauthorizedAccountRoles`](https://eth-sepolia.blockscout.com/tx/0x81a96bd85c01825eeb781870cece78030ddbe21d07d748119a1d6ac59d720a7f).

The dashboard resolves all of this live through the Universal Resolver; nothing on it is hard-coded.

### Bloxchain (Particle CS): a treasury the agent can't move alone

The Ethereum treasury is a **BasicAccount** minted from the official **BasicFactory** on Sepolia (`createx-v1.1.0` catalog): [`0x37bE3e8BeBBcf0c413aC16e74C1dC34627843Aa1`](https://eth-sepolia.blockscout.com/address/0x37bE3e8BeBBcf0c413aC16e74C1dC34627843Aa1). Owner and recovery are the human; the broadcaster is the agent; the time lock is one day. [`agent/src/treasury/setup.ts`](agent/src/treasury/setup.ts) applies the account's three locks with `@bloxchain/sdk` 2.0.2 and `@bloxchain/contracts` 2.0.0: whitelist `transfer(address,uint256)` for tUSD only, grant the owner `SIGN_META_REQUEST_AND_APPROVE` and the agent `EXECUTE_META_REQUEST_AND_APPROVE`.

| Action | Result |
|---|---|
| Owner signs a 150 tUSD payout, agent broadcasts it | [executed](https://eth-sepolia.blockscout.com/tx/0x392bf20e2a0bb15804a6b9e26cc632094b11815884549597344e0b4aad695abe) |
| Owner signs a payout of a token that is not whitelisted | [refused: `TargetNotWhitelisted`](https://eth-sepolia.blockscout.com/tx/0x6f365462a3aae4cbc53e37c65da8d61eb85c0daea7766c09663ca3e3f0337902) |
| Agent signs its own payout | [refused: `SignerNotAuthorized`](https://eth-sepolia.blockscout.com/tx/0xe86899ba13d4dd5970aab81c34cf21fa02f779d55d8c8dd11f4087534e1c365b) |

Builder feedback: sent to the Particle CS team on the ETHGlobal Discord, because the Bloxchain Builder Feedback Form's network grid requires an answer on every row and would not accept a Sepolia-only deployment.

## Run it

Requirements: [Foundry](https://getfoundry.sh), Node.js 22.

```bash
git clone --recursive https://github.com/Emart29/leash && cd leash
forge test                      # 19 tests: pool + every vault rule
cd agent && npm ci
cp .env.example .env            # AGENT_PRIVATE_KEY, OWNER_PRIVATE_KEY, GEMINI_API_KEY, TREASURY_OWNER_PRIVATE_KEY
```

| Command | What it does |
|---|---|
| `npm run tick` | One agent step on Hedera: read, decide, log on HCS, trade, update ENS status |
| `npm run tick -- --inject` | Same, with a planted prompt-injection note in the market data |
| `npm run tick -- --pool unlisted --action buy_hbar --amount 2000 --send-refused` | Red-team: force a forbidden trade and send it so the refusal lands on chain |
| `npm run approve` | List trades waiting for the owner; `-- --approve <id>`, `-- --reject <id>`, `-- --pause` |
| `npm run mover -- --sell-hbar 40000` | Another trader moves the pool price so the agent has a gap to react to |
| `npm run payout -- --amount 150` | Owner-signed treasury payout broadcast by the agent (`--token unlisted`, `--self-signed` for the refusals) |
| `npm run treasury:setup` / `npm run ens:setup` | Create the Bloxchain treasury / the ENS names (idempotent) |

### Bring your own model

Gemini is the default. Any OpenAI-compatible chat API works with your own key (OpenAI, OpenRouter, Mistral, Groq, a local Ollama), set in `agent/.env`:

```bash
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=https://api.openai.com/v1
LLM_API_KEY=...
LLM_MODEL=gpt-4o-mini
```

The model's answer is parsed and type-checked; a malformed answer stops the step instead of trading on a guess. Every decision record on HCS names the model that made it. Swapping models changes how smart the agent is, not what it is allowed to do: the vault holds any model to the same rules.

Deploy your own vault: `forge script script/DeployHedera.s.sol --rpc-url hedera_testnet --broadcast --slow` with `OWNER_KEY`, `AGENT_ADDRESS` and `PRICE_E6` set.

## Repository

```
src/                  LeashVault, LeashPool, TestToken (Solidity)
test/                 Foundry tests
script/               Hedera deployment
agent/src/            tick (agent step), brain (Gemini), market, hcs, owner, mover
agent/src/treasury/   Bloxchain governed account: setup and payouts
agent/src/ens/        ENSv2 names, records, delegated status
docs/                 live dashboard (GitHub Pages)
deployments/          addresses and demo transactions
```

## Notes and limits

- Testnet only. The tokens and the pool are Leash's own test market, so the agent's trading edge is demonstrated, not proven on real liquidity.
- Hedera's consensus nodes are reached over gRPC-web (HTTPS), which works behind proxies that block raw gRPC.
- On Sepolia's current fork, storage writes cost more than the Bloxchain SDK's default gas envelopes; the scripts set larger limits.
- `leash.eth` was already taken on ENSv2 Sepolia, so the project uses `leashai.eth`.

## Built with AI assistance

ETHGlobal asks for clear attribution, so here it is in full.

- **Emmanuel Chinonso Nwanguma** defined the product, the guardrail rules and limits, the partner choices and the demo; made the design calls and reviewed the results; set up the accounts, wallets and keys; and recorded the narration of the demo video.
- **Claude Code (Anthropic)** wrote most of the code and text under that direction:
  - contracts and tests: `src/`, `test/`, `script/`;
  - the agent and its partner integrations: `agent/src/` (Hedera agent loop, Gemini prompt, HCS log, owner tools, the Bloxchain treasury in `agent/src/treasury/`, the ENS names and records in `agent/src/ens/`);
  - the dashboard in `docs/` (redesigned twice by a Claude Code design sub-agent from Emmanuel's feedback); `docs/vendor/viem.js` is the public viem library, bundled unchanged;
  - this README, the deployment files and the GitHub Actions workflows;
  - the demo video edit (screen recording with Playwright, subtitles with ffmpeg) and the submission images.
- **Google Gemini** runs inside the product as the agent's decision model.

No spec-driven tools were used. The commit history shows the build step by step.
