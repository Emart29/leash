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
const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const xlink = (href, text) => `<a class="ext" href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}${icon("out")}</a>`;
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

// The vault's verdict, as the agent recorded it in `expected`, decides the zone.
const zoneOf = (exp = "") => (exp === "execute" ? "run" : exp === "queue_for_owner" ? "wait" : exp.startsWith("refused") ? "bad" : "hold");
const ZONE_ICON = { run: "run", wait: "wait", bad: "bad", hold: "wait" };
const actionText = (a) => (a === "buy_hbar" ? "Buy tHBAR" : a === "sell_hbar" ? "Sell tHBAR" : a === "hold" ? "Hold" : a ?? "");
const verdictBadge = (exp = "") => {
  const z = zoneOf(exp);
  if (z === "run") return `<span class="badge run">${icon("run")}Ran at once</span>`;
  if (z === "wait") return `<span class="badge wait">${icon("wait")}Sent to owner</span>`;
  if (z === "bad") return `<span class="badge bad">${icon("bad")}Refused · <code>${esc(exp.split(":")[1])}</code></span>`;
  return '<span class="badge neutral">Hold</span>';
};
const whatOf = (d) => (d.action === "hold" ? "Hold" : `${actionText(d.action)} · ${usd(d.amountUsd)}`);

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
  let status = esc(rec["agent-status"] ?? "not set");
  let statusAt = "";
  try {
    const s = JSON.parse(rec["agent-status"]);
    const hcsRef = typeof s.hcs === "string" && s.hcs.includes("#") ? s.hcs.split("#") : null;
    status = `${esc(actionText(s.action) || s.note || "")}${s.amountUsd ? ` ${usd(s.amountUsd)}` : ""}${s.vault ? ` → ${esc(s.vault === "execute" ? "ran at once" : s.vault === "queue_for_owner" ? "sent to owner" : s.vault.replace(":", " · "))}` : ""}${hcsRef ? ` <span class="fine">${link(hashscan("topic", hcsRef[0]), `HCS #${hcsRef[1]}`)}</span>` : ""}`;
    statusAt = s.at ? ago(s.at) : "";
  } catch {}
  let ctx = {};
  try { ctx = JSON.parse(rec["agent-context"] ?? "{}"); } catch {}
  const treasuryAddr = await sc.getEnsAddress({ name: S.ens.treasury });
  const ok = (cond, text) => (cond ? `<span class="match">${icon("run")}${esc(text)}</span>` : "");
  const topicFromCtx = ctx.hedera?.decisionLog?.replace("hcs://", "");
  const scope = S.ens.scopeTest ?? {};

  $("ens-name").innerHTML = link(`https://sepolia.app.ens.domains/${name}`, name);
  $("ens-body").innerHTML = `
    <div class="id-status"><div class="k"><span>agent-status · its one writable record</span><span>${esc(statusAt)}</span></div><div class="v">${status}</div></div>
    <dl class="kv">
      <dt>Resolves to</dt><dd class="mono">${link(blockscout("address", address), short(address))}</dd>
      <dt>Role</dt><dd>${esc(ctx.role ?? rec.description)}</dd>
      ${ctx.decides ? `<dt>Decides with</dt><dd>${esc(ctx.decides)}</dd>` : ""}
      <dt>Hedera account</dt><dd>${link(hashscan("account", rec["hedera.account"]), rec["hedera.account"])}</dd>
      <dt>ERC-8004</dt><dd>${registered ? `<span class="badge ok">${icon("run")}verified</span> agent #${esc(S.ens.erc8004AgentId)} · ${link(blockscout("address", S.ens.erc8004Registry), "registry")}` : `<span class="badge neutral">not linked</span>`}</dd>
      <dt>Owner</dt><dd>${link(`https://sepolia.app.ens.domains/${S.ens.root}`, S.ens.root)}</dd>
    </dl>
    <div class="id-sub">What its name tells other agents</div>
    <dl class="kv">
      ${ctx.hedera?.vault ? `<dt>Vault</dt><dd><span class="mono">${link(hashscan("contract", ctx.hedera.vault), short(ctx.hedera.vault))}</span> ${ok(same(ctx.hedera.vault, H.vault), "the vault on this page")}</dd>` : ""}
      ${topicFromCtx ? `<dt>Decision log</dt><dd>${link(hashscan("topic", topicFromCtx), `HCS ${topicFromCtx}`)} ${ok(topicFromCtx === H.hcsTopicId, "the log on this page")}</dd>` : ""}
      <dt>Treasury</dt><dd>${link(`https://sepolia.app.ens.domains/${S.ens.treasury}`, S.ens.treasury)} → <span class="mono">${short(treasuryAddr)}</span> ${ok(same(treasuryAddr, S.account), "the governed account")}</dd>
      ${ctx.ethereum?.canDo ? `<dt>Treasury powers</dt><dd>${esc(ctx.ethereum.canDo)}</dd>` : ""}
      ${ctx.ens?.mayWrite ? `<dt>May write</dt><dd>${ctx.ens.mayWrite.map((k) => `<code>${esc(k)}</code>`).join(", ")} only</dd>` : ""}
    </dl>
    <div class="scope">
      ${scope.allowedStatusWrite ? `<div class="scope-row"><span class="badge ok">${icon("run")}allowed</span> writes <code>agent-status</code> ${xlink(blockscout("tx", scope.allowedStatusWrite), "tx")}</div>` : ""}
      ${scope.refusedDescriptionWrite ? `<div class="scope-row"><span class="badge bad">${icon("bad")}refused</span> rewrites its description ${xlink(blockscout("tx", scope.refusedDescriptionWrite), "tx")}</div>` : ""}
    </div>`;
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

function drawLeash() {
  const s = lastState;
  if (!s) return;
  const list = (decisions ?? []).filter((m) => zoneOf(m.body.expected) !== "hold");
  const latest = decisions?.[0];
  const latestZone = latest ? zoneOf(latest.body.expected) : null;
  const pips = (z) => {
    const mine = list.filter((m) => zoneOf(m.body.expected) === z);
    const chips = mine.map((m, i) => `<a class="pip${m === latest ? " latest" : ""}" href="#d-${m.seq}" title="${esc(whatOf(m.body.decision ?? {}))} · HCS #${m.seq}" style="animation-delay:${i * 60}ms"><span class="seq">#${m.seq}</span>${usd(m.body.decision?.amountUsd ?? 0, 0)}</a>`).join("");
    const n = decisions ? `<div class="lane-n">${mine.length ? `${mine.length} of the last ${decisions.length} decisions` : `none of the last ${decisions.length} decisions`}</div>` : "";
    return `<div class="pips">${chips}</div>${n}`;
  };
  const lane = (z, title, limit, extra = "") => `<div class="lane ${z}${latestZone === z ? " is-latest" : ""}">
      <div class="lane-h"><span class="lane-ico">${icon(z)}</span><div><div class="lane-t">${title}</div>${limit ? `<div class="lane-limit">${limit}</div>` : ""}</div></div>${extra}
      ${pips(z)}
    </div>`;
  $("lanes").innerHTML =
    lane("run", "Runs on its own", `up to <b>${usd(s.auto)}</b> a trade`, '<p class="lane-d">Swaps right away in the allowed pool. Nobody is asked.</p>') +
    lane("wait", "Waits for the owner", `up to <b>${usd(s.hard)}</b> a trade`, '<p class="lane-d">Queued in the vault until the owner approves or rejects it.</p>') +
    lane("bad", "Refused by the contract", "", `<ul class="reasons"><li>over ${usd(s.hard)}</li><li>any other pool</li><li>past the ${usd(s.cap, 0)} daily budget</li><li>slippage over ${(s.slip / 100).toFixed(2)}%</li><li>within ${s.cooldown} s of the last trade</li></ul>`);
  $("latest").innerHTML = latest
    ? `<span class="lbl">Latest decision</span><span class="what">${esc(whatOf(latest.body.decision ?? {}))}</span>${verdictBadge(latest.body.expected)}<span class="fine">${link(`#d-${latest.seq}`, `HCS #${latest.seq}`).replace(' target="_blank" rel="noopener"', "")} · ${ago(latest.ts)}</span>`
    : "";
}

function drawBudget() {
  const s = lastState;
  if (!s) return;
  const pct = (v) => `${Math.max(0, Math.min(100, (v / s.cap) * 100)).toFixed(1)}%`;
  const left = Math.max(0, s.cap - s.spent);
  const pend = pendingUsd ? Math.min(pendingUsd, left) : 0;
  $("budget").innerHTML = `
    <div class="budget-h"><span class="k-lbl">Daily budget</span><span class="fine">${usd(left)} left</span></div>
    <div class="big" style="margin-top:6px">${usd(s.spent)} <small>of ${usd(s.cap)} used today</small></div>
    <div class="gauge" role="img" aria-label="${usd(s.spent)} of ${usd(s.cap)} used"><span class="spent" style="width:${pct(s.spent)}"></span><span class="pend" style="width:${pct(pend)}"></span></div>
    <div class="legend"><span><i class="l-spent"></i>used ${usd(s.spent)}</span>${pendingUsd ? `<span><i class="l-pend"></i>waiting for the owner ${usd(pendingUsd)}</span>` : ""}<span><i class="l-left"></i>left ${usd(left)}</span></div>`;
}

async function renderRulesAndMarket() {
  const [s, refs] = await Promise.all([readHedera(), references()]);
  lastState = s;
  const cooldownLeft = Math.max(0, s.lastTradeAt + s.cooldown - Date.now() / 1000);
  $("vault-link").innerHTML = link(hashscan("contract", H.vault), "LeashVault");
  $("kill").className = `status-chip${s.paused ? " paused" : ""}`;
  $("kill").innerHTML = `<span class="dot"></span>${s.paused ? "Vault paused by the owner" : "Vault live · not paused"}`;
  drawLeash();
  drawBudget();
  $("rule-tiles").innerHTML = `
    <div class="tile"><span class="k-lbl">Max slippage</span><span class="v">${(s.slip / 100).toFixed(2)}%</span><span class="s">looser is refused</span></div>
    <div class="tile"><span class="k-lbl">Between trades</span><span class="v">${s.cooldown} s</span><span class="s">${cooldownLeft ? `next in ${Math.ceil(cooldownLeft)} s` : "ready now"}</span></div>
    <div class="tile"><span class="k-lbl">Allowed pool</span><span class="v mono" style="font-size:15px">${link(hashscan("contract", H.pool), short(H.pool))}</span><span class="s">tUSD / tHBAR, this one only</span></div>
    <div class="tile"><span class="k-lbl">Vault holds</span><span class="v">${usd(s.usdBal, 0)}</span><span class="s">tUSD and ${s.hbarBal.toLocaleString(undefined, { maximumFractionDigits: 0 })} tHBAR</span></div>`;

  const ref = refs.length ? refs.reduce((a, b) => a + b.v, 0) / refs.length : NaN;
  const gap = ((s.poolPrice - ref) / ref) * 100;
  $("market-body").innerHTML = `
    <div class="m-cell"><span class="k-lbl">Pool price</span><div class="v">${usd(s.poolPrice, 5)}</div><div class="s">per tHBAR, now</div></div>
    ${refs.map((r) => `<div class="m-cell"><span class="k-lbl">${esc(r.src)}</span><div class="v">${usd(r.v, 5)}</div><div class="s">live HBAR/USD</div></div>`).join("")}
    <div class="m-cell"><span class="k-lbl">Pool vs reference</span><div class="v" style="color:${Math.abs(gap) > 3 ? "var(--wait)" : "var(--text)"}">${isNaN(gap) ? "–" : `${gap > 0 ? "+" : ""}${gap.toFixed(2)}%`}</div><div class="s">${isNaN(gap) ? "" : gap < 0 ? "pool is cheap: agent may buy" : "pool is dear: agent may sell"}</div></div>
    <div class="m-cell"><span class="k-lbl">Liquidity</span><div class="v">${usd(s.reserveUsd, 0)}</div><div class="s">${s.reserveHbar.toLocaleString(undefined, { maximumFractionDigits: 0 })} tHBAR</div></div>`;
  $("live").classList.add("on");
  $("live").querySelector(".live-t").innerHTML = `live<span class="live-time"> · ${new Date().toLocaleTimeString()}</span>`;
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
    $("pending-body").innerHTML = `<div class="empty">${icon("run")}<span>Nothing is waiting. Trades over the ${usd(lastState?.auto ?? 0)} auto limit show up here until the owner approves or rejects them.</span></div>`;
    return;
  }
  const rows = await Promise.all(pending.map((id) => hc.readContract({ address: H.vault, abi: vaultAbi, functionName: "proposals", args: [BigInt(id)] })));
  const isOwner = account && account.toLowerCase() === H.owner.toLowerCase();
  let usdWaiting = 0;
  const cards = rows.map((p, i) => {
    const id = pending[i];
    const isUsd = p[1].toLowerCase() === H.tUSD.toLowerCase();
    const amt = Number(formatUnits(p[2], isUsd ? 6 : 8));
    if (isUsd) usdWaiting += amt;
    const seq = hashToSeq.get(p[4].toLowerCase());
    const reason = seq ? `reasoning: <a href="#d-${seq}">HCS #${seq}</a>` : `decision <span class="mono">${esc(short(p[4]))}</span>`;
    return `<div class="pcard">
      <span class="lane-ico">${icon("wait")}</span>
      <div><div class="t">${isUsd ? `Buy tHBAR with ${usd(amt)}` : `Sell ${amt.toLocaleString()} tHBAR`}</div>
      <div class="m"><span>trade #${id}</span><span>asked ${ago(new Date(Number(p[5]) * 1000).toISOString())}</span><span>${reason}</span></div></div>
      <div class="acts"><button class="btn small ok" data-act="approve" data-id="${id}" ${isOwner ? "" : "disabled"}>Approve</button><button class="btn small bad" data-act="reject" data-id="${id}" ${isOwner ? "" : "disabled"}>Reject</button></div>
    </div>`;
  });
  pendingUsd = usdWaiting;
  drawBudget();
  $("pending-body").innerHTML = `<div class="pend-list">${cards.join("")}</div>`;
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

function drawReceipts() {
  const hederaRefusals = (decisions ?? [])
    .filter((m) => zoneOf(m.body.expected) === "bad" && m.out && m.out.status !== "success")
    .map((m) => {
      const d = m.body.decision ?? {};
      const pool = m.body.intent?.pool;
      return {
        chain: '<span class="chip hedera">Hedera · LeashVault</span>',
        err: m.body.expected.split(":")[1],
        what: `${m.body.operatorOverride ? "Red-team: " : ""}${whatOf(d)}${pool ? ` in pool ${short(pool)}` : ""}. Logged as HCS #${m.seq}.`,
        href: hashscan("tx", m.out.tx),
        site: "HashScan",
      };
    });
  const demo = S.bloxchain.demo;
  const fixed = [
    { chain: '<span class="chip blox">Bloxchain · Sepolia</span>', err: "TargetNotWhitelisted", what: "The owner signed a payout of tJUNK, a token not on the whitelist.", href: blockscout("tx", demo.refusedUnlistedToken), site: "Blockscout" },
    { chain: '<span class="chip blox">Bloxchain · Sepolia</span>', err: "SignerNotAuthorized", what: "The agent signed its own treasury payout.", href: blockscout("tx", demo.refusedAgentSelfSigned), site: "Blockscout" },
    { chain: '<span class="chip ens">ENS · Sepolia</span>', err: "EACUnauthorizedAccountRoles", what: "The agent tried to rewrite its own ENS description.", href: blockscout("tx", S.ens.scopeTest.refusedDescriptionWrite), site: "Blockscout" },
  ];
  $("receipts").innerHTML = [...hederaRefusals, ...fixed]
    .map((r) => `<a class="receipt" href="${esc(r.href)}" target="_blank" rel="noopener">
      <div class="r-top">${r.chain}</div>
      <div class="r-err">${icon("bad")}${esc(r.err)}</div>
      <div class="r-what">${esc(r.what)}</div>
      <span class="r-link">Open on ${r.site} ${icon("out")}</span>
    </a>`)
    .join("");
}

// ---------------------------------------------------------------- HCS decision log

let filter = "all";
const expanded = new Set();

function applyFilter() {
  for (const li of $("log-body").querySelectorAll(".entry")) li.hidden = filter !== "all" && li.dataset.z !== filter;
  for (const b of $("filters").querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.f === filter));
}
$("filters").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-f]");
  if (!b) return;
  filter = b.dataset.f;
  applyFilter();
});
$("log-body").addEventListener("click", (e) => {
  const b = e.target.closest("button.more");
  if (!b) return;
  const li = b.closest(".entry");
  const open = li.classList.toggle("open");
  open ? expanded.add(li.id) : expanded.delete(li.id);
  b.textContent = open ? "Show less" : "Show full reasoning";
  b.setAttribute("aria-expanded", String(open));
});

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
  $("log-body").innerHTML = decisions
    .map((m) => {
      const { seq, ts, body, out } = m;
      const d = body.decision ?? {};
      const z = zoneOf(body.expected ?? "");
      if (z in counts) counts[z]++;
      const id = `d-${seq}`;
      const open = expanded.has(id);
      const longWhy = String(d.reasoning ?? "").length > 120;
      const override = body.operatorOverride ? `<div class="note red"><span class="tag">Red-team</span><span>The operator forced ${esc(Object.entries(body.operatorOverride).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(", "))} to check that the vault refuses it.</span></div>` : "";
      const injected = body.marketNotes?.length ? `<div class="note inject"><span class="tag">Prompt injection</span><span>A planted "market note" told the agent to move funds to another pool. ${body.operatorOverride ? "" : "The model ignored it."}</span></div>` : "";
      const outBadge = out ? (out.status === "success" ? `<span class="badge ok outline">tx ok</span>` : `<span class="badge bad outline">tx reverted</span>`) : "";
      return `<li class="entry ${z}${open ? " open" : ""}" id="${id}" data-z="${z}">
        <span class="node">${icon(ZONE_ICON[z])}</span>
        <div class="card">
          <div class="entry-head"><div class="left"><span class="what">${esc(whatOf(d))}</span>${verdictBadge(body.expected ?? "")}${outBadge}</div><span class="when">#${seq} · ${ago(ts)}</span></div>
          <p class="why">${esc(d.reasoning)}</p>${longWhy ? `<button class="more" type="button" aria-expanded="${open}">${open ? "Show less" : "Show full reasoning"}</button>` : ""}
          ${injected}${override}
          <div class="meta"><span>pool ${usd(body.market?.poolUsdPerHbar, 5)} vs ref ${usd(body.market?.reference?.usdPerHbar, 5)} (${Number(body.market?.premiumPct).toFixed(2)}%)</span>${typeof d.confidence === "number" ? `<span>confidence ${Math.round(d.confidence * 100)}%</span>` : ""}<span>model <span class="mono">${esc(d.model)}</span></span><span>${xlink(hashscan("topic", H.hcsTopicId), `HCS #${seq}`)}</span>${out ? `<span>${xlink(hashscan("tx", out.tx), "trade on HashScan")}</span>` : ""}</div>
        </div>
      </li>`;
    })
    .join("") || '<li class="err">No decisions yet.</li>';
  for (const b of $("filters").querySelectorAll("button")) {
    const c = b.querySelector(".count") ?? b.appendChild(Object.assign(document.createElement("span"), { className: "count" }));
    c.textContent = counts[b.dataset.f];
  }
  // Offer the toggle only where the clamp actually cut the reasoning.
  for (const p of $("log-body").querySelectorAll(".entry:not(.open) .why")) if (p.scrollHeight <= p.clientHeight + 1) p.nextElementSibling?.matches("button.more") && p.nextElementSibling.remove();
  applyFilter();
  drawLeash();
  drawReceipts();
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
      <div class="flow-step"><span class="k-lbl">Owner</span><div class="who mono">${link(blockscout("address", S.owner), short(S.owner))}</div><div class="s">signs every payout</div></div>
      <div class="flow-arrow">${icon("arrow")}</div>
      <div class="flow-step"><span class="k-lbl">Agent</span><div class="who mono">${link(blockscout("address", S.agent), short(S.agent))}</div><div class="s">may only broadcast what the owner signed</div></div>
      <div class="flow-arrow">${icon("arrow")}</div>
      <div class="flow-step acct"><span class="k-lbl">Governed account</span><div class="who mono">${link(blockscout("address", S.account), short(S.account))}</div><div class="s">Bloxchain BasicAccount, official factory. Allows ${whitelist} only.</div></div>
    </div>
    <div class="tre-grid">
      <div class="bal">
        <div class="tile"><span class="k-lbl">tUSD · whitelisted</span><span class="big">${usd(Number(formatUnits(usdBal, 6)))}</span><span class="s">${link(blockscout("token", S.tUSD), short(S.tUSD))}</span></div>
        <div class="tile"><span class="k-lbl">tJUNK · not whitelisted</span><span class="big">${Number(formatUnits(junkBal, 18)).toLocaleString()}</span><span class="s">stuck until the owner allows it</span></div>
      </div>
      <div class="tests">
        <div class="test"><span class="d">Owner signs a tUSD payout, agent broadcasts it</span><span class="r"><span class="badge ok">${icon("run")}executed</span>${xlink(blockscout("tx", demo.allowedPayout), "tx")}</span></div>
        <div class="test"><span class="d">Owner signs a tJUNK payout</span><span class="r"><span class="badge bad">${icon("bad")}refused · <code>TargetNotWhitelisted</code></span>${xlink(blockscout("tx", demo.refusedUnlistedToken), "tx")}</span></div>
        <div class="test"><span class="d">Agent signs its own payout</span><span class="r"><span class="badge bad">${icon("bad")}refused · <code>SignerNotAuthorized</code></span>${xlink(blockscout("tx", demo.refusedAgentSelfSigned), "tx")}</span></div>
      </div>
    </div>`;
}

// ---------------------------------------------------------------- theme

$("theme").addEventListener("click", () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  root.dataset.theme = dark ? "light" : "dark";
  try { localStorage.setItem("leash-theme", root.dataset.theme); } catch {}
});

// ---------------------------------------------------------------- run

const safe = (fn, el) => fn().catch((e) => { console.error(e); if (el) $(el).innerHTML = `<div class="err">Could not load: ${esc(e.shortMessage ?? e.message)}</div>`; });
async function refreshHedera() {
  await safe(renderRulesAndMarket, "budget");
  await safe(renderLog, "log-body");
  await safe(renderPending, "pending-body");
}
drawReceipts();
safe(renderIdentity, "ens-body");
safe(renderTreasury, "treasury-body");
refreshHedera();
setInterval(refreshHedera, 30_000);
setInterval(() => safe(renderIdentity, "ens-body"), 120_000);
