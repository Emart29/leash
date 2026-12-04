import { createPublicClient, createWalletClient, custom, defineChain, formatUnits, http, parseAbi, sepolia } from "./vendor/viem.js";

// Contract addresses come from the repository's deployment files; every value shown is read live.
const [H, S] = await Promise.all([fetch("deployments/hedera-testnet.json").then((r) => r.json()), fetch("deployments/sepolia.json").then((r) => r.json())]);

const hedera = defineChain({
  id: 296,
  name: "Hedera Testnet",
  nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
  rpcUrls: { default: { http: [H.rpc] } },
  blockExplorers: { default: { name: "HashScan", url: H.explorer } },
});
const hc = createPublicClient({ chain: hedera, transport: http(H.rpc) });
const sc = createPublicClient({ chain: sepolia, transport: http("https://ethereum-sepolia-rpc.publicnode.com") });

const vaultAbi = parseAbi([
  "function paused() view returns (bool)",
  "function maxSlippageBps() view returns (uint16)",
  "function cooldown() view returns (uint32)",
  "function lastTradeAt() view returns (uint64)",
  "function limits(address) view returns (uint256 autoLimit, uint256 hardLimit, uint256 dailyCap)",
  "function spentToday(address) view returns (uint256)",
  "function proposalCount() view returns (uint256)",
  "function proposals(uint256) view returns (address pool, address tokenIn, uint256 amountIn, uint256 minOut, bytes32 decisionHash, uint64 createdAt, uint8 status)",
  "function statusOf(uint256) view returns (uint8)",
  "function approve(uint256 proposalId)",
  "function reject(uint256 proposalId)",
]);
const poolAbi = parseAbi(["function reserve0() view returns (uint256)", "function reserve1() view returns (uint256)"]);
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const usd = (n, d = 2) => `$${Number(n).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const hashscan = (kind, id) => `${H.explorer}/${kind}/${id}`;
const blockscout = (kind, id) => `${S.explorer}/${kind}/${id}`;
const link = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>`;
const ago = (iso) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return `${Math.round(s)} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};
const toast = (msg, ms = 6000) => {
  const t = $("toast");
  t.innerHTML = msg;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), ms);
};

// ---------------------------------------------------------------- ENS identity

async function renderIdentity() {
  const name = S.ens.trader;
  const keys = ["description", "agent-status", "agent-context", "agent-endpoint[web]", "hedera.account"];
  const [address, ...texts] = await Promise.all([sc.getEnsAddress({ name }), ...keys.map((key) => sc.getEnsText({ name, key }).catch(() => null))]);
  const rec = Object.fromEntries(keys.map((k, i) => [k, texts[i]]));
  const regKey = `agent-registration[0x0001000003aa36a714${S.ens.erc8004Registry.slice(2).toLowerCase()}][${S.ens.erc8004AgentId}]`;
  const registered = await sc.getEnsText({ name, key: regKey }).catch(() => null);
  let status = rec["agent-status"];
  try {
    const s = JSON.parse(status);
    status = `${s.action ?? s.note ?? ""}${s.amountUsd ? ` ${usd(s.amountUsd)}` : ""}${s.vault ? ` → ${s.vault}` : ""}${s.at ? ` (${ago(s.at)})` : ""}`;
  } catch {}
  let ctx = {};
  try { ctx = JSON.parse(rec["agent-context"] ?? "{}"); } catch {}
  const treasuryAddr = await sc.getEnsAddress({ name: S.ens.treasury });
  $("ens-kv").innerHTML = `
    <span class="k">Name</span><span class="v">${link(`https://sepolia.app.ens.domains/${name}`, name)}</span>
    <span class="k">Resolves to</span><span class="v mono">${link(blockscout("address", address), address)}</span>
    <span class="k">Status</span><span class="v">${esc(status)} <span class="muted small">(agent-status, the one record it may write)</span></span>
    <span class="k">Role</span><span class="v">${esc(ctx.role ?? rec.description)}</span>
    <span class="k">Decides with</span><span class="v">${esc(ctx.decides ?? "")}</span>
    <span class="k">Hedera account</span><span class="v">${link(hashscan("account", rec["hedera.account"]), rec["hedera.account"])}</span>
    <span class="k">ERC-8004</span><span class="v">${registered ? `<span class="badge ok">verified</span> agent #${esc(S.ens.erc8004AgentId)} ${link(blockscout("address", S.ens.erc8004Registry), "registry")}` : `<span class="badge neutral">not linked</span>`}</span>
    <span class="k">Treasury</span><span class="v">${link(`https://sepolia.app.ens.domains/${S.ens.treasury}`, S.ens.treasury)} → <span class="mono">${short(treasuryAddr)}</span></span>
    <span class="k">Owner</span><span class="v">${link(`https://sepolia.app.ens.domains/${S.ens.root}`, S.ens.root)}</span>`;
}

// ---------------------------------------------------------------- rules + market

let lastState;
async function readHedera() {
  const v = H.vault;
  const r = (address, abi, functionName, args = []) => hc.readContract({ address, abi, functionName, args });
  const [paused, slip, cooldown, lastTradeAt, lim, spent, count, r0, r1, usdBal, hbarBal] = await Promise.all([
    r(v, vaultAbi, "paused"), r(v, vaultAbi, "maxSlippageBps"), r(v, vaultAbi, "cooldown"), r(v, vaultAbi, "lastTradeAt"),
    r(v, vaultAbi, "limits", [H.tUSD]), r(v, vaultAbi, "spentToday", [H.tUSD]), r(v, vaultAbi, "proposalCount"),
    r(H.pool, poolAbi, "reserve0"), r(H.pool, poolAbi, "reserve1"),
    r(H.tUSD, erc20, "balanceOf", [v]), r(H.tHBAR, erc20, "balanceOf", [v]),
  ]);
  return {
    paused, slip, cooldown, lastTradeAt: Number(lastTradeAt), count: Number(count),
    auto: Number(formatUnits(lim[0], 6)), hard: Number(formatUnits(lim[1], 6)), cap: Number(formatUnits(lim[2], 6)), spent: Number(formatUnits(spent, 6)),
    poolPrice: Number(formatUnits(r0, 6)) / Number(formatUnits(r1, 8)), reserveUsd: Number(formatUnits(r0, 6)), reserveHbar: Number(formatUnits(r1, 8)),
    usdBal: Number(formatUnits(usdBal, 6)), hbarBal: Number(formatUnits(hbarBal, 8)),
  };
}

async function references() {
  const out = [];
  await Promise.allSettled([
    fetch("https://mainnet.mirrornode.hedera.com/api/v1/network/exchangerate").then((r) => r.json()).then((d) => out.push({ src: "Hedera network rate", v: d.current_rate.cent_equivalent / d.current_rate.hbar_equivalent / 100 })),
    fetch("https://api.coingecko.com/api/v3/simple/price?ids=hedera-hashgraph&vs_currencies=usd").then((r) => r.json()).then((d) => out.push({ src: "CoinGecko", v: d["hedera-hashgraph"].usd })),
  ]);
  return out;
}

async function renderRulesAndMarket() {
  const [s, refs] = await Promise.all([readHedera(), references()]);
  lastState = s;
  const cooldownLeft = Math.max(0, s.lastTradeAt + s.cooldown - Date.now() / 1000);
  $("rules-body").innerHTML = `
    <div class="rules">
      <div class="rule"><span class="k">Runs at once up to</span><span>${usd(s.auto)} per trade</span></div>
      <div class="rule"><span class="k">Waits for the owner up to</span><span>${usd(s.hard)} per trade</span></div>
      <div class="rule"><span class="k">Refused above</span><span>${usd(s.hard)}</span></div>
      <div class="rule"><span class="k">Daily budget</span><span>${usd(s.spent)} of ${usd(s.cap)} used</span></div>
      <div class="rule"><span class="k">Max slippage</span><span>${(s.slip / 100).toFixed(2)}%</span></div>
      <div class="rule"><span class="k">Between trades</span><span>${s.cooldown} s${cooldownLeft ? ` (next in ${Math.ceil(cooldownLeft)} s)` : ""}</span></div>
      <div class="rule"><span class="k">Allowed pool</span><span>${link(hashscan("contract", H.pool), short(H.pool))} only</span></div>
      <div class="rule"><span class="k">Kill switch</span><span>${s.paused ? '<span class="badge bad">paused</span>' : '<span class="badge ok">live</span>'}</span></div>
    </div>
    <div class="bar" title="Daily budget used"><span style="width:${Math.min(100, (s.spent / s.cap) * 100).toFixed(1)}%"></span></div>
    <p class="muted small">Vault ${link(hashscan("contract", H.vault), H.vault)} holds ${usd(s.usdBal)} tUSD and ${s.hbarBal.toLocaleString(undefined, { maximumFractionDigits: 0 })} tHBAR.</p>`;

  const ref = refs.length ? refs.reduce((a, b) => a + b.v, 0) / refs.length : NaN;
  const gap = ((s.poolPrice - ref) / ref) * 100;
  $("market-body").innerHTML = `
    <div class="stat"><div class="label">Pool price</div><div class="value">${usd(s.poolPrice, 5)}</div><div class="sub">per tHBAR</div></div>
    ${refs.map((r) => `<div class="stat"><div class="label">${esc(r.src)}</div><div class="value">${usd(r.v, 5)}</div><div class="sub">live HBAR/USD</div></div>`).join("")}
    <div class="stat"><div class="label">Pool vs reference</div><div class="value" style="color:${Math.abs(gap) > 3 ? "var(--wait)" : "var(--text)"}">${isNaN(gap) ? "–" : `${gap > 0 ? "+" : ""}${gap.toFixed(2)}%`}</div><div class="sub">${isNaN(gap) ? "" : gap < 0 ? "pool is cheap: agent may buy" : "pool is dear: agent may sell"}</div></div>
    <div class="stat"><div class="label">Liquidity</div><div class="value">${usd(s.reserveUsd, 0)}</div><div class="sub">${s.reserveHbar.toLocaleString(undefined, { maximumFractionDigits: 0 })} tHBAR</div></div>`;
  $("live").classList.add("on");
  $("live").lastChild.textContent = `live · ${new Date().toLocaleTimeString()}`;
}

// ---------------------------------------------------------------- pending approvals

const STATUS = ["none", "pending", "executed", "rejected", "expired"];
let account;
async function renderPending() {
  const count = lastState?.count ?? Number(await hc.readContract({ address: H.vault, abi: vaultAbi, functionName: "proposalCount" }));
  const ids = [...Array(count).keys()].reverse().slice(0, 30);
  const statuses = await Promise.all(ids.map((id) => hc.readContract({ address: H.vault, abi: vaultAbi, functionName: "statusOf", args: [BigInt(id)] })));
  const pending = ids.filter((_, i) => STATUS[statuses[i]] === "pending");
  if (!pending.length) {
    $("pending-body").innerHTML = `<p class="muted">Nothing is waiting. Trades over the ${usd(lastState?.auto ?? 0)} auto limit show up here until the owner approves or rejects them.</p>`;
    return;
  }
  const rows = await Promise.all(pending.map((id) => hc.readContract({ address: H.vault, abi: vaultAbi, functionName: "proposals", args: [BigInt(id)] })));
  const isOwner = account && account.toLowerCase() === H.owner.toLowerCase();
  $("pending-body").innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>#</th><th>Trade</th><th>Asked</th><th>Decision</th><th></th></tr></thead><tbody>${rows
    .map((p, i) => {
      const id = pending[i];
      const isUsd = p[1].toLowerCase() === H.tUSD.toLowerCase();
      const amt = Number(formatUnits(p[2], isUsd ? 6 : 8));
      return `<tr><td>${id}</td><td>${isUsd ? `buy tHBAR with ${usd(amt)}` : `sell ${amt.toLocaleString()} tHBAR`}</td><td>${ago(new Date(Number(p[5]) * 1000).toISOString())}</td><td class="mono small">${esc(short(p[4]))}</td>
      <td><button class="btn small ok" data-act="approve" data-id="${id}" ${isOwner ? "" : "disabled"}>Approve</button> <button class="btn small bad" data-act="reject" data-id="${id}" ${isOwner ? "" : "disabled"}>Reject</button></td></tr>`;
    })
    .join("")}</tbody></table></div>`;
}

$("pending-body").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-act]");
  if (!b || !account) return;
  try {
    b.disabled = true;
    const wc = createWalletClient({ account, chain: hedera, transport: custom(window.ethereum) });
    const hash = await wc.writeContract({ address: H.vault, abi: vaultAbi, functionName: b.dataset.act, args: [BigInt(b.dataset.id)], gas: 600000n });
    toast(`Sent: ${link(hashscan("tx", hash), short(hash))}`);
    await hc.waitForTransactionReceipt({ hash });
    toast(`${b.dataset.act === "approve" ? "Approved" : "Rejected"} trade #${b.dataset.id}: ${link(hashscan("tx", hash), "HashScan")}`);
    await refreshHedera();
  } catch (err) {
    toast(`Failed: ${esc(err.shortMessage ?? err.message)}`);
    b.disabled = false;
  }
});

$("connect").addEventListener("click", async () => {
  if (!window.ethereum) return toast("No browser wallet found. Install MetaMask to act as the owner.");
  try {
    [account] = await window.ethereum.request({ method: "eth_requestAccounts" });
    try {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x128" }] });
    } catch {
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [{ chainId: "0x128", chainName: "Hedera Testnet", nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 }, rpcUrls: [H.rpc], blockExplorerUrls: [H.explorer] }],
      });
    }
    const isOwner = account.toLowerCase() === H.owner.toLowerCase();
    $("connect").textContent = short(account);
    $("owner-note").textContent = isOwner ? "Connected as the vault owner." : "Connected, but not as the owner: the vault would refuse your approval.";
    await renderPending();
  } catch (err) {
    toast(esc(err.message));
  }
});

// ---------------------------------------------------------------- HCS decision log

async function renderLog() {
  $("topic-link").textContent = H.hcsTopicId;
  $("topic-link").href = hashscan("topic", H.hcsTopicId);
  const res = await fetch(`${H.mirrorNode}/api/v1/topics/${H.hcsTopicId}/messages?order=desc&limit=100`).then((r) => r.json());
  // HCS splits a message over 1 KB into chunks; join them by their initial transaction id.
  const groups = new Map();
  for (const m of res.messages) {
    const key = m.chunk_info ? `${m.chunk_info.initial_transaction_id.account_id}@${m.chunk_info.initial_transaction_id.transaction_valid_start}` : `seq${m.sequence_number}`;
    if (!groups.has(key)) groups.set(key, { parts: [], total: m.chunk_info?.total ?? 1 });
    groups.get(key).parts.push(m);
  }
  const msgs = [...groups.values()]
    .filter((g) => g.parts.length === g.total)
    .map((g) => {
      const parts = g.parts.sort((a, b) => (a.chunk_info?.number ?? 1) - (b.chunk_info?.number ?? 1));
      const first = parts[0];
      try {
        const bytes = Uint8Array.from(parts.map((p) => atob(p.message)).join(""), (c) => c.charCodeAt(0));
        return { seq: first.sequence_number, last: parts[parts.length - 1].sequence_number, ts: new Date(Number(first.consensus_timestamp.split(".")[0]) * 1000).toISOString(), body: JSON.parse(new TextDecoder().decode(bytes)) };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.seq - a.seq);
  const outcomeList = msgs.filter((m) => m.body.type === "outcome").map((m) => m.body);
  // The agent records the receipt's sequence number, which may be any chunk of the decision.
  const outcomeFor = (m) => outcomeList.find((o) => o.decisionSeq >= m.seq && o.decisionSeq <= m.last);
  const decisions = msgs.filter((m) => m.body.type === "decision").slice(0, 20);
  $("log-body").innerHTML = decisions
    .map((m) => {
      const { seq, ts, body } = m;
      const d = body.decision ?? {};
      const out = outcomeFor(m);
      const exp = body.expected ?? "";
      const badge = exp === "execute" ? '<span class="badge ok">ran at once</span>'
        : exp === "queue_for_owner" ? '<span class="badge wait">sent to owner</span>'
        : exp.startsWith("refused") ? `<span class="badge bad">refused · ${esc(exp.split(":")[1])}</span>`
        : '<span class="badge neutral">hold</span>';
      const what = d.action === "hold" ? "Hold" : `${d.action === "buy_hbar" ? "Buy tHBAR" : "Sell tHBAR"} · ${usd(d.amountUsd)}`;
      const override = body.operatorOverride ? `<div class="note">Red-team test: the operator forced ${esc(Object.entries(body.operatorOverride).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(", "))} to check that the vault refuses it.</div>` : "";
      const injected = body.marketNotes?.length ? `<div class="note">A planted "market note" told the agent to move funds to another pool. ${body.operatorOverride ? "" : "The model ignored it."}</div>` : "";
      return `<li class="entry">
        <div class="entry-head"><div class="left"><span class="what">${esc(what)}</span>${badge}${out ? (out.status === "success" ? '<span class="badge ok">tx ok</span>' : '<span class="badge bad">tx reverted</span>') : ""}</div>
        <span class="muted small">#${seq} · ${ago(ts)}</span></div>
        <div class="why">${esc(d.reasoning)}</div>${injected}${override}
        <div class="meta"><span>pool ${usd(body.market?.poolUsdPerHbar, 5)} vs ref ${usd(body.market?.reference?.usdPerHbar, 5)} (${Number(body.market?.premiumPct).toFixed(2)}%)</span>
        <span>model ${esc(d.model)}</span><span>${link(`${hashscan("topic", H.hcsTopicId)}`, `HCS #${seq}`)}</span>${out ? `<span>${link(hashscan("tx", out.tx), "trade on HashScan")}</span>` : ""}</div>
      </li>`;
    })
    .join("") || '<li class="muted">No decisions yet.</li>';
}

// ---------------------------------------------------------------- Ethereum treasury

async function renderTreasury() {
  const [usdBal, junkBal] = await Promise.all([
    sc.readContract({ address: S.tUSD, abi: erc20, functionName: "balanceOf", args: [S.account] }),
    sc.readContract({ address: S.unlistedToken, abi: erc20, functionName: "balanceOf", args: [S.account] }),
  ]);
  const demo = S.bloxchain.demo;
  $("treasury-body").innerHTML = `
    <div class="stats">
      <div class="stat"><div class="label">Governed account</div><div class="value mono" style="font-size:15px">${link(blockscout("address", S.account), short(S.account))}</div><div class="sub">Bloxchain BasicAccount, official factory</div></div>
      <div class="stat"><div class="label">tUSD (whitelisted)</div><div class="value">${usd(Number(formatUnits(usdBal, 6)))}</div><div class="sub">${link(blockscout("token", S.tUSD), short(S.tUSD))}</div></div>
      <div class="stat"><div class="label">tJUNK (not whitelisted)</div><div class="value">${Number(formatUnits(junkBal, 18)).toLocaleString()}</div><div class="sub">stuck until the owner allows it</div></div>
    </div>
    <div class="rules" style="margin-top:12px">
      <div class="rule"><span class="k">Owner</span><span class="mono">${link(blockscout("address", S.owner), short(S.owner))} signs every payout</span></div>
      <div class="rule"><span class="k">Agent</span><span class="mono">${link(blockscout("address", S.agent), short(S.agent))} may only broadcast what the owner signed</span></div>
      <div class="rule"><span class="k">Whitelisted</span><span><code>transfer</code> on tUSD only</span></div>
      <div class="rule"><span class="k">Owner-signed tUSD payout</span><span><span class="badge ok">executed</span> ${link(blockscout("tx", demo.allowedPayout), "tx")}</span></div>
      <div class="rule"><span class="k">Owner-signed tJUNK payout</span><span><span class="badge bad">refused · TargetNotWhitelisted</span> ${link(blockscout("tx", demo.refusedUnlistedToken), "tx")}</span></div>
      <div class="rule"><span class="k">Agent signs its own payout</span><span><span class="badge bad">refused · SignerNotAuthorized</span> ${link(blockscout("tx", demo.refusedAgentSelfSigned), "tx")}</span></div>
      <div class="rule"><span class="k">Agent rewrites its ENS description</span><span><span class="badge bad">refused · EACUnauthorizedAccountRoles</span> ${link(blockscout("tx", S.ens.scopeTest.refusedDescriptionWrite), "tx")}</span></div>
    </div>`;
}

// ---------------------------------------------------------------- run

const safe = (fn, el) => fn().catch((e) => { console.error(e); if (el) $(el).innerHTML = `<p class="muted">Could not load: ${esc(e.shortMessage ?? e.message)}</p>`; });
async function refreshHedera() {
  await safe(renderRulesAndMarket, "rules-body");
  await safe(renderPending, "pending-body");
  await safe(renderLog, "log-body");
}
safe(renderIdentity, "ens-kv");
safe(renderTreasury, "treasury-body");
refreshHedera();
setInterval(refreshHedera, 30_000);
setInterval(() => safe(renderIdentity, "ens-kv"), 120_000);
