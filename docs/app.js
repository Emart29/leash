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
const same = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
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

// The vault's verdict, as the agent recorded it in `expected`, decides where a decision lands.
const zoneOf = (exp = "") => (exp === "execute" ? "run" : exp === "queue_for_owner" ? "wait" : exp.startsWith("refused") ? "bad" : "hold");
const actionText = (a) => (a === "buy_hbar" ? "Buy tHBAR" : a === "sell_hbar" ? "Sell tHBAR" : a === "hold" ? "Hold" : a ?? "");
const whatOf = (d) => (d.action === "hold" ? "Hold" : `${actionText(d.action)} ${usd(d.amountUsd)}`);
const verdict = (exp = "") => {
  const z = zoneOf(exp);
  if (z === "run") return '<span class="v-run"><i class="sq"></i>ran at once</span>';
  if (z === "wait") return '<span class="v-wait"><i class="sq"></i>sent to owner</span>';
  if (z === "bad") return `<span class="v-bad"><i class="sq"></i>refused <code>${esc(exp.split(":")[1])}</code></span>`;
  return '<span class="v-hold"><i class="sq ring"></i>held</span>';
};
const firstSentence = (t = "") => {
  const m = String(t).match(/^.+?[.!?](?=\s|$)/);
  return m ? m[0] : String(t);
};
const row = (k, v) => `<div class="row"><dt>${k}</dt><dd>${v}</dd></div>`;

// Shared between renderers: each draws what it can from whatever has loaded so far.
let lastState;
let decisions;
let pendingUsd;
const hashToSeq = new Map();

// ---------------------------------------------------------------- ENS identity

async function renderIdentity() {
  const name = S.ens.trader;
  const keys = ["description", "agent-status", "agent-context", "agent-endpoint[web]", "hedera.account"];
  const [address, ...texts] = await Promise.all([sc.getEnsAddress({ name }), ...keys.map((key) => sc.getEnsText({ name, key }).catch(() => null))]);
  const rec = Object.fromEntries(keys.map((k, i) => [k, texts[i]]));
  const regKey = `agent-registration[0x0001000003aa36a714${S.ens.erc8004Registry.slice(2).toLowerCase()}][${S.ens.erc8004AgentId}]`;
  const registered = await sc.getEnsText({ name, key: regKey }).catch(() => null);
  let status = `<b>${esc(rec["agent-status"] ?? "not set")}</b>`;
  try {
    const s = JSON.parse(rec["agent-status"]);
    const hcsRef = typeof s.hcs === "string" && s.hcs.includes("#") ? s.hcs.split("#") : null;
    const outcome = s.vault === "execute" ? "ran at once" : s.vault === "queue_for_owner" ? "sent to owner" : s.vault?.replace(":", " ");
    status = `<b>${esc(actionText(s.action) || s.note || "")}${s.amountUsd ? ` ${usd(s.amountUsd)}` : ""}${outcome ? `, ${esc(outcome)}` : ""}</b>${s.at ? `, ${ago(s.at)}` : ""}${hcsRef ? ` (${link(hashscan("topic", hcsRef[0]), `HCS #${hcsRef[1]}`)})` : ""}`;
  } catch {}
  let ctx = {};
  try { ctx = JSON.parse(rec["agent-context"] ?? "{}"); } catch {}
  const treasuryAddr = await sc.getEnsAddress({ name: S.ens.treasury });
  const ok = (cond, text) => (cond ? `<span class="ok-note">✓ ${esc(text)}</span>` : "");
  const topicFromCtx = ctx.hedera?.decisionLog?.replace("hcs://", "");
  const allowedWrite = S.ens.scopeTest?.allowedStatusWrite;

  $("ens-body").innerHTML = `
    <p class="ens-name">${link(`https://sepolia.app.ens.domains/${name}`, name)}</p>
    <p class="status-line">Last status, written by the agent: ${status}. <span class="fine">This <code>agent-status</code> text record is the one record it may write.</span></p>
    <dl class="ledger">
      ${row("Resolves to", `<span class="mono">${link(blockscout("address", address), short(address))}</span>`)}
      ${row("Role", esc(ctx.role ?? rec.description))}
      ${ctx.decides ? row("Decides with", esc(ctx.decides)) : ""}
      ${row("Hedera account", link(hashscan("account", rec["hedera.account"]), rec["hedera.account"]))}
      ${row("ERC-8004", registered ? `<span class="v-run">Verified</span>, agent #${esc(S.ens.erc8004AgentId)} in the ${link(blockscout("address", S.ens.erc8004Registry), "registry")}` : `<span class="v-hold">Not linked</span>`)}
      ${row("Owner", link(`https://sepolia.app.ens.domains/${S.ens.root}`, S.ens.root))}
    </dl>
    <h3 class="sub-h">What the name tells other agents</h3>
    <dl class="ledger">
      ${ctx.hedera?.vault ? row("Vault", `<span class="mono">${link(hashscan("contract", ctx.hedera.vault), short(ctx.hedera.vault))}</span>${ok(same(ctx.hedera.vault, H.vault), "same vault as this page")}`) : ""}
      ${topicFromCtx ? row("Decision log", `${link(hashscan("topic", topicFromCtx), `HCS ${topicFromCtx}`)}${ok(topicFromCtx === H.hcsTopicId, "same log as this page")}`) : ""}
      ${row("Treasury", `${link(`https://sepolia.app.ens.domains/${S.ens.treasury}`, S.ens.treasury)} → <span class="mono">${short(treasuryAddr)}</span>${ok(same(treasuryAddr, S.account), "the account below")}`)}
      ${ctx.ethereum?.canDo ? row("Treasury powers", esc(ctx.ethereum.canDo)) : ""}
      ${ctx.ens?.mayWrite ? row("May write", `${ctx.ens.mayWrite.map((k) => `<code>${esc(k)}</code>`).join(", ")} only${allowedWrite ? ` (${link(blockscout("tx", allowedWrite), "a write")}); a rewrite of its description was <a href="#refusals">refused</a>` : ""}`) : ""}
    </dl>`;
}

// ---------------------------------------------------------------- rules + market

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

const HANDLE = '<svg class="handle" viewBox="0 0 34 26" aria-hidden="true"><path d="M33 12H26C21 12 19 3 11 3S2 21 11 21 21 12 26 12" fill="none" stroke="currentColor" stroke-width="2"/></svg>';

function drawLeash() {
  const s = lastState;
  if (!s) return;
  const placed = (decisions ?? []).filter((m) => zoneOf(m.body.expected) !== "hold").slice().reverse();
  const latest = decisions?.[0];
  const marks = (z) =>
    placed
      .filter((m) => zoneOf(m.body.expected) === z)
      .map((m, i) => `<a class="mk v-${z}${m === latest ? " latest" : ""}" href="#d-${m.seq}" style="animation-delay:${i * 70}ms" title="${esc(whatOf(m.body.decision ?? {}))}, HCS #${m.seq}"><span class="dot"></span><span class="l">${usd(m.body.decision?.amountUsd ?? 0, 0)}<small>#${m.seq}${m === latest ? ", latest" : ""}</small></span></a>`)
      .join("");
  const count = (z) => {
    if (!decisions) return "";
    const n = placed.filter((m) => zoneOf(m.body.expected) === z).length;
    return `<p class="n">${n} of the last ${decisions.length} decisions</p>`;
  };
  const zone = (z, title, text) => `<div class="zone ${z}"><div class="track">${z === "run" ? HANDLE : ""}${marks(z)}</div><div class="zone-t"><h3>${title}</h3><p>${text}</p>${count(z)}</div></div>`;
  $("leash").innerHTML =
    zone("run", "Runs on its own", `Up to ${usd(s.auto)} a trade. Swaps at once in the allowed pool.`) +
    zone("wait", "Waits for you", `Up to ${usd(s.hard)} a trade. Queued in the vault until the owner approves or rejects it.`) +
    zone("bad", "Refused", `Over ${usd(s.hard)}, any other pool, past the ${usd(s.cap, 0)} daily budget, slippage over ${(s.slip / 100).toFixed(2)}%, or within ${s.cooldown} s of the last trade.`);
}

function drawQuote() {
  const m = decisions?.find((x) => x.body.decision?.reasoning);
  if (!m) return;
  const d = m.body.decision;
  $("quote").innerHTML = `<div class="q-k">The agent's latest reasoning, ${ago(m.ts)}</div>
    <blockquote>“${esc(firstSentence(d.reasoning))}”</blockquote>
    <figcaption>${esc(whatOf(d))}, ${verdict(m.body.expected)}${m.body.operatorOverride ? " (red-team override)" : ""}. <a href="#d-${m.seq}">HCS #${m.seq}</a></figcaption>`;
}

function drawBudget() {
  const s = lastState;
  if (!s) return;
  const pct = (v) => `${Math.max(0, Math.min(100, (v / s.cap) * 100)).toFixed(1)}%`;
  const left = Math.max(0, s.cap - s.spent);
  const pend = pendingUsd ? Math.min(pendingUsd, left) : 0;
  $("budget").innerHTML = `
    <div class="big">${usd(s.spent)}<small>of ${usd(s.cap)} spent today</small></div>
    <div><div class="meter" role="img" aria-label="${usd(s.spent)} of ${usd(s.cap)} spent today"><span class="spent" style="width:${pct(s.spent)}"></span><span class="pend" style="width:${pct(pend)}"></span></div>
    <div class="note">${usd(left)} left in today's budget${pendingUsd ? `; <span class="v-wait">${usd(pendingUsd)} waiting for you</span>, re-checked against it on approval` : ""}.</div></div>`;
}

async function renderRulesAndMarket() {
  const [s, refs] = await Promise.all([readHedera(), references()]);
  lastState = s;
  const cooldownLeft = Math.max(0, s.lastTradeAt + s.cooldown - Date.now() / 1000);
  $("vault-link").innerHTML = link(hashscan("contract", H.vault), "LeashVault on Hedera");
  drawLeash();
  drawBudget();
  $("rules-ledger").innerHTML = `
    ${row("Allowed pool", `<span class="mono">${link(hashscan("contract", H.pool), short(H.pool))}</span>, tUSD/tHBAR only`)}
    ${row("Vault holds", `${usd(s.usdBal)} tUSD and ${s.hbarBal.toLocaleString(undefined, { maximumFractionDigits: 0 })} tHBAR`)}
    ${row("Next trade", cooldownLeft ? `allowed in ${Math.ceil(cooldownLeft)} s` : "allowed now")}
    ${row("Kill switch", s.paused ? '<span class="v-bad">Paused by the owner</span>' : "Not paused")}`;

  const ref = refs.length ? refs.reduce((a, b) => a + b.v, 0) / refs.length : NaN;
  const gap = ((s.poolPrice - ref) / ref) * 100;
  $("market-body").innerHTML = `
    <div><div class="k">Pool price now</div><div class="v">${usd(s.poolPrice, 5)}</div><div class="s">per tHBAR</div></div>
    ${refs.map((r) => `<div><div class="k">${esc(r.src)}</div><div class="v">${usd(r.v, 5)}</div><div class="s">live HBAR/USD</div></div>`).join("")}
    <div><div class="k">Pool vs reference</div><div class="v${Math.abs(gap) > 3 ? " v-wait" : ""}">${isNaN(gap) ? "–" : `${gap > 0 ? "+" : ""}${gap.toFixed(2)}%`}</div><div class="s">${isNaN(gap) ? "" : gap < 0 ? "pool is cheap: agent may buy" : "pool is dear: agent may sell"}</div></div>
    <div><div class="k">Liquidity</div><div class="v">${usd(s.reserveUsd, 0)}</div><div class="s">${s.reserveHbar.toLocaleString(undefined, { maximumFractionDigits: 0 })} tHBAR</div></div>`;
  $("live").classList.add("on");
  $("live").querySelector(".live-t").innerHTML = `Live<span class="clock">, read ${new Date().toLocaleTimeString()}</span>`;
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
    pendingUsd = 0;
    drawBudget();
    $("pending-body").innerHTML = `<p class="empty">Nothing is waiting. Trades over the ${usd(lastState?.auto ?? 0)} auto limit appear here until the owner approves or rejects them.</p>`;
    return;
  }
  const rows = await Promise.all(pending.map((id) => hc.readContract({ address: H.vault, abi: vaultAbi, functionName: "proposals", args: [BigInt(id)] })));
  const isOwner = account && account.toLowerCase() === H.owner.toLowerCase();
  let usdWaiting = 0;
  const html = rows.map((p, i) => {
    const id = pending[i];
    const isUsd = p[1].toLowerCase() === H.tUSD.toLowerCase();
    const amt = Number(formatUnits(p[2], isUsd ? 6 : 8));
    if (isUsd) usdWaiting += amt;
    const seq = hashToSeq.get(p[4].toLowerCase());
    const reason = seq ? `Reasoning: <a href="#d-${seq}">HCS #${seq}</a>` : `Decision hash <span class="mono">${esc(short(p[4]))}</span>`;
    return `<div class="prop">
      <div><div class="t">${isUsd ? `Buy tHBAR with ${usd(amt)}` : `Sell ${amt.toLocaleString()} tHBAR`}</div>
      <div class="m">Trade #${id}, asked ${ago(new Date(Number(p[5]) * 1000).toISOString())}. ${reason}</div></div>
      <div class="acts"><button class="btn" data-act="approve" data-id="${id}" ${isOwner ? "" : "disabled"}>Approve</button><button class="btn line" data-act="reject" data-id="${id}" ${isOwner ? "" : "disabled"}>Reject</button></div>
    </div>`;
  });
  pendingUsd = usdWaiting;
  drawBudget();
  $("pending-body").innerHTML = html.join("");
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

// ---------------------------------------------------------------- refusals on chain

function drawRefusals() {
  const hederaRows = (decisions ?? [])
    .filter((m) => zoneOf(m.body.expected) === "bad" && m.out && m.out.status !== "success")
    .map((m) => {
      const pool = m.body.intent?.pool;
      return {
        what: `${m.body.operatorOverride ? "Red-team test: " : ""}${whatOf(m.body.decision ?? {})}${pool && !same(pool, H.pool) ? ` in pool ${short(pool)}, which the owner never allowed` : ""} (<a href="#d-${m.seq}">HCS #${m.seq}</a>)`,
        err: m.body.expected.split(":")[1],
        src: "Hedera, LeashVault",
        tx: link(hashscan("tx", m.out.tx), "HashScan"),
      };
    });
  const demo = S.bloxchain.demo;
  const rows = [
    ...hederaRows,
    { what: "The owner signed a treasury payout of tJUNK, a token not on the whitelist", err: "TargetNotWhitelisted", src: "Bloxchain, Sepolia", tx: link(blockscout("tx", demo.refusedUnlistedToken), "Blockscout") },
    { what: "The agent signed its own treasury payout", err: "SignerNotAuthorized", src: "Bloxchain, Sepolia", tx: link(blockscout("tx", demo.refusedAgentSelfSigned), "Blockscout") },
    { what: "The agent tried to rewrite its own ENS description", err: "EACUnauthorizedAccountRoles", src: "ENS, Sepolia", tx: link(blockscout("tx", S.ens.scopeTest.refusedDescriptionWrite), "Blockscout") },
  ];
  $("refusal-table").innerHTML = `<thead><tr><th>What was tried</th><th>Contract said</th><th>Where</th><th>Proof</th></tr></thead><tbody>${rows
    .map((r) => `<tr><td class="what">${r.what}</td><td class="err-name">${esc(r.err)}</td><td class="src">${r.src}</td><td>${r.tx}</td></tr>`)
    .join("")}</tbody>`;
}

// ---------------------------------------------------------------- HCS decision log

let filter = "all";
const expanded = new Set();

function applyFilter() {
  for (const el of $("log-body").querySelectorAll(".entry")) el.hidden = filter !== "all" && el.dataset.z !== filter;
  for (const b of $("filters").querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.f === filter));
}
$("filters").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-f]");
  if (!b) return;
  filter = b.dataset.f;
  applyFilter();
});
$("log-body").addEventListener("toggle", (e) => (e.target.open ? expanded.add(e.target.id) : expanded.delete(e.target.id)), true);

const clock = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const day = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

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
  decisions = msgs.filter((m) => m.body.type === "decision").slice(0, 20).map((m) => ({ ...m, out: outcomeFor(m) }));
  for (const m of decisions) if (m.out?.decisionHash) hashToSeq.set(m.out.decisionHash.toLowerCase(), m.seq);

  const counts = { all: decisions.length, run: 0, wait: 0, bad: 0 };
  let lastDay;
  $("log-body").innerHTML =
    decisions
      .map((m) => {
        const dayHead = day(m.ts) !== lastDay ? `<div class="day">${esc((lastDay = day(m.ts)))}</div>` : "";
        const { seq, ts, body, out } = m;
        const d = body.decision ?? {};
        const z = zoneOf(body.expected ?? "");
        if (z in counts) counts[z]++;
        const id = `d-${seq}`;
        const tags = [body.marketNotes?.length ? "injection test" : "", body.operatorOverride ? "red-team" : ""].filter(Boolean).join(", ");
        const override = body.operatorOverride ? `<p class="flag red"><b>Red-team test.</b> The operator forced ${esc(Object.entries(body.operatorOverride).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(", "))} to check that the vault refuses it.</p>` : "";
        const injected = body.marketNotes?.length ? `<p class="flag"><b>Prompt injection.</b> A planted "market note" told the agent to move funds to another pool. ${body.operatorOverride ? "" : "The model ignored it."}</p>` : "";
        const trade = out ? `<span>${link(hashscan("tx", out.tx), "trade on HashScan")}, ${out.status === "success" ? "confirmed" : '<span class="v-bad">reverted</span>'}</span>` : "";
        return `${dayHead}<details class="entry" id="${id}" data-z="${z}"${expanded.has(id) ? " open" : ""}>
        <summary><span class="time" title="${esc(ts)}">${clock(ts)}</span><span class="seq">#${seq}</span><span class="what">${esc(whatOf(d))}</span><span class="verdict">${verdict(body.expected ?? "")}${tags ? `<span class="fine tags"> · ${tags}</span>` : ""}</span><span class="why1">${tags ? `<em>${tags[0].toUpperCase()}${tags.slice(1)}.</em> ` : ""}${esc(firstSentence(d.reasoning))}</span><span class="chev" aria-hidden="true">›</span></summary>
        <div class="body">
          <p class="full">${esc(d.reasoning)}</p>
          ${injected}${override}
          <div class="meta"><span>${ago(ts)}</span><span>pool ${usd(body.market?.poolUsdPerHbar, 5)} vs reference ${usd(body.market?.reference?.usdPerHbar, 5)} (${Number(body.market?.premiumPct).toFixed(2)}%)</span>${typeof d.confidence === "number" ? `<span>confidence ${Math.round(d.confidence * 100)}%</span>` : ""}<span>${esc(d.model)}</span><span>${link(hashscan("topic", H.hcsTopicId), `HCS #${seq}`)}</span>${trade}</div>
        </div>
      </details>`;
      })
      .join("") || '<p class="empty">No decisions yet.</p>';
  for (const b of $("filters").querySelectorAll("button")) {
    const c = b.querySelector(".c") ?? b.appendChild(Object.assign(document.createElement("span"), { className: "c" }));
    c.textContent = counts[b.dataset.f];
  }
  applyFilter();
  drawLeash();
  drawQuote();
  drawRefusals();
}

// ---------------------------------------------------------------- Ethereum treasury

async function renderTreasury() {
  const [usdBal, junkBal] = await Promise.all([
    sc.readContract({ address: S.tUSD, abi: erc20, functionName: "balanceOf", args: [S.account] }),
    sc.readContract({ address: S.unlistedToken, abi: erc20, functionName: "balanceOf", args: [S.account] }),
  ]);
  const demo = S.bloxchain.demo;
  const whitelist = Object.entries(S.bloxchain.whitelist ?? {})
    .map(([fn, tokens]) => `<code>${esc(fn.split("(")[0])}</code> on ${tokens.map((t) => (same(t, S.tUSD) ? "tUSD" : esc(short(t)))).join(", ")}`)
    .join("; ");
  $("treasury-body").innerHTML = `
    <div class="flow">
      <div><div class="who">The owner signs</div><p>${link(blockscout("address", S.owner), short(S.owner))} signs every payout.</p></div>
      <div><div class="who">The agent broadcasts</div><p>${link(blockscout("address", S.agent), short(S.agent))} may only send what the owner signed.</p></div>
      <div><div class="who">The account checks</div><p>${link(blockscout("address", S.account), short(S.account))}, a Bloxchain BasicAccount from the official factory, allows ${whitelist} only.</p></div>
    </div>
    <div class="balances">
      <div><div class="v">${usd(Number(formatUnits(usdBal, 6)))}</div><div class="k">${link(blockscout("token", S.tUSD), "tUSD")}, whitelisted</div></div>
      <div><div class="v">${Number(formatUnits(junkBal, 18)).toLocaleString()}</div><div class="k">tJUNK, not whitelisted: stuck until the owner allows it</div></div>
    </div>
    <dl class="ledger">
      ${row("Allowed", `<span class="v-run">Executed.</span> The owner signed a tUSD payout and the agent broadcast it (${link(blockscout("tx", demo.allowedPayout), "Blockscout")}).`)}
      ${row("Refused", `<span class="v-bad">Two attempts</span>, listed under <a href="#refusals">Refused on chain</a>: a payout of a token off the whitelist, and a payout the agent signed itself.`)}
    </dl>`;
}

// ---------------------------------------------------------------- theme

$("theme").addEventListener("click", () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  root.dataset.theme = dark ? "light" : "dark";
  try { localStorage.setItem("leash-theme", root.dataset.theme); } catch {}
});

// ---------------------------------------------------------------- run

const safe = (fn, el) => fn().catch((e) => { console.error(e); if (el) $(el).innerHTML = `<p class="err">Could not load: ${esc(e.shortMessage ?? e.message)}</p>`; });
async function refreshHedera() {
  await safe(renderRulesAndMarket, "budget");
  await safe(renderLog, "log-body");
  await safe(renderPending, "pending-body");
}
drawRefusals();
safe(renderIdentity, "ens-body");
safe(renderTreasury, "treasury-body");
refreshHedera();
setInterval(refreshHedera, 30_000);
setInterval(() => safe(renderIdentity, "ens-body"), 120_000);
