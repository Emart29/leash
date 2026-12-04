import { setAgentStatus, tryRewriteDescription } from "./status.js";
const ok = await setAgentStatus(JSON.stringify({ at: new Date().toISOString(), note: "scope test: allowed key" }));
console.log(`agent-status write (allowed): https://eth-sepolia.blockscout.com/tx/${ok}`);
const bad = await tryRewriteDescription();
console.log(`description write (${bad.reason}): https://eth-sepolia.blockscout.com/tx/${bad.hash} status ${bad.status}`);
