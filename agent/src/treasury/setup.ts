import { parseUnits, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  BasicFactory,
  EngineBlox,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC_SEL,
  GUARD_CONTROLLER_OPERATION_TYPES as GC_OP,
  GuardConfigActionType,
  GuardController,
  RUNTIME_RBAC_FUNCTION_SELECTORS as RBAC_SEL,
  RUNTIME_RBAC_OPERATION_TYPES as RBAC_OP,
  RoleConfigActionType,
  RuntimeRBAC,
  TxAction,
  basicFactorySendGasLimit,
  createBitmapFromActions,
  encodeAddFunctionToRole,
  encodeAddTargetToWhitelist,
  getOfficialAddress,
  getOfficialBasicMint,
  guardConfigBatchExecutionParams,
  roleConfigBatchExecutionParams,
  waitForTransactionAndAssertInner,
} from "@bloxchain/sdk";
import { erc20Abi } from "../abi.js";
import { agentKey, agentWallet, loadDeployment, network, ownerKey, ownerWallet, publicClient, saveDeployment, sepolia, signRequestAndApprove } from "./client.js";

/// Sets up the Leash treasury on Sepolia as a Bloxchain governed account (BasicAccount from the official BasicFactory):
///   1. mint the account: owner = the human, broadcaster = the agent, recovery = the human, 1-day time lock;
///   2. whitelist only tUSD for transfer(address,uint256);
///   3. grant the owner the right to sign a governed transfer and the agent the right to execute one.
/// Then fund it with tUSD. Each step reads the chain first, so a re-run sends nothing new.
// Sepolia's newer fork prices storage well above the SDK's default envelopes (1M / 2M), so config batches get more room.
const GUARD_BATCH_GAS = 4_000_000n;
const ROLE_BATCH_GAS = 6_000_000n;
const d = loadDeployment();
const owner = privateKeyToAccount(ownerKey());
const agent = privateKeyToAccount(agentKey());
const client = publicClient as never;

if (!d.account) {
  const { factory } = getOfficialBasicMint(network);
  const f = new BasicFactory(client, ownerWallet() as never, factory, sepolia, basicFactorySendGasLimit(network));
  const res = await f.cloneBlox(
    { initialOwner: owner.address, broadcaster: agent.address, recovery: owner.address, timeLockPeriodSec: 86_400n },
    { from: owner.address },
  );
  const receipt = await res.wait();
  d.account = f.cloneAddressFromReceipt(receipt as never) as Address;
  saveDeployment(d);
  console.log(`minted governed account ${d.account} in ${res.hash}`);
}
const account = d.account!;
const transfer = EngineBlox.ERC20_TRANSFER_SELECTOR;

const guard = new GuardController(client, agentWallet() as never, account, sepolia);
const listed = await guard.getFunctionWhitelistTargets(transfer, agent.address).catch(() => [] as Address[]);
if (!listed.some((t) => t.toLowerCase() === d.tUSD.toLowerCase())) {
  const guardDefs = getOfficialAddress(network, "GuardControllerDefinitions");
  const params = guardConfigBatchExecutionParams(client, guardDefs, [
    { actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST, data: encodeAddTargetToWhitelist(client, guardDefs, transfer, d.tUSD) },
  ]);
  const signed = await signRequestAndApprove(account, { address: owner.address, key: ownerKey() }, GC_SEL.GUARD_CONFIG_BATCH_META_SELECTOR, {
    target: account,
    gasLimit: GUARD_BATCH_GAS,
    operationType: GC_OP.CONTROLLER_CONFIG_BATCH,
    executionSelector: GC_SEL.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
    executionParams: params,
  });
  const res = await guard.guardConfigBatchRequestAndApprove(signed, { from: agent.address, gas: GUARD_BATCH_GAS + 500_000n } as never);
  await waitForTransactionAndAssertInner(client, res.hash);
  console.log(`whitelisted tUSD for transfer in ${res.hash}`);
}

const rbac = new RuntimeRBAC(client, agentWallet() as never, account, sepolia);
const handler = [GC_SEL.REQUEST_AND_APPROVE_EXECUTION_SELECTOR];
const grants = [
  { role: EngineBlox.OWNER_ROLE, actions: [TxAction.SIGN_META_REQUEST_AND_APPROVE] },
  { role: EngineBlox.BROADCASTER_ROLE, actions: [TxAction.EXECUTE_META_REQUEST_AND_APPROVE] },
];
const missing = [];
for (const g of grants) {
  const rows = (await rbac.getActiveRolePermissions(g.role).catch(() => [])) as { functionSelector: string }[];
  if (!rows.some((r) => r.functionSelector?.toLowerCase() === transfer.toLowerCase())) missing.push(g);
}
if (missing.length) {
  const rbacDefs = getOfficialAddress(network, "RuntimeRBACDefinitions");
  const params = roleConfigBatchExecutionParams(
    client,
    rbacDefs,
    missing.map((g) => ({
      actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
      data: encodeAddFunctionToRole(client, rbacDefs, g.role, {
        functionSelector: transfer,
        grantedActionsBitmap: createBitmapFromActions(g.actions),
        handlerForSelectors: handler,
      }),
    })),
  );
  const signed = await signRequestAndApprove(account, { address: owner.address, key: ownerKey() }, RBAC_SEL.ROLE_CONFIG_BATCH_META_SELECTOR, {
    target: account,
    gasLimit: ROLE_BATCH_GAS,
    operationType: RBAC_OP.ROLE_CONFIG_BATCH,
    executionSelector: RBAC_SEL.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
    executionParams: params,
  });
  const res = await rbac.roleConfigBatchRequestAndApprove(signed, { from: agent.address, gas: ROLE_BATCH_GAS + 500_000n } as never);
  await waitForTransactionAndAssertInner(client, res.hash);
  console.log(`granted ${missing.length} role permission(s) in ${res.hash}`);
}

const balance = (await publicClient.readContract({ address: d.tUSD, abi: erc20Abi, functionName: "balanceOf", args: [account] })) as bigint;
if (balance === 0n) {
  const w = ownerWallet();
  for (const token of [d.tUSD, d.unlistedToken]) {
    const decimals = token === d.tUSD ? 6 : 18;
    const hash = await w.writeContract({ address: token, abi: erc20Abi, functionName: "mint", args: [account, parseUnits("10000", decimals)] });
    await publicClient.waitForTransactionReceipt({ hash });
  }
  console.log("funded the treasury with 10,000 tUSD (and 10,000 of a token the owner never whitelisted)");
}
console.log(`treasury ${account} ready: ${sepolia.blockExplorers.default.url}/address/${account}`);
