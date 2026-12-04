import { concat, encodeAbiParameters, keccak256, pad, parseAbi, stringToHex, toHex, type Address, type Hex } from "viem";
import { namehash, packetToBytes } from "viem/ens";

export const ENS = {
  ethRegistrar: "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3",
  ethRegistry: "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4",
  verifiableFactory: "0xda70306c98e97ece36f997a21368e53298572991",
  permissionedResolverImpl: "0x115eb53f0c60696633855f90b138178fb40b2b2c",
  mockUsdc: "0x240b0316df57887dbbe58b586508b19e633a14aa",
  erc8004Identity: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
} as const satisfies Record<string, Address>;

export const LABEL = "leashai";
export const ROOT = `${LABEL}.eth`;
export const TRADER = `trader.${ROOT}`;
export const TREASURY = `treasury.${ROOT}`;

export const dns = (name: string): Hex => toHex(packetToBytes(name));
export { namehash };

/// ERC-7930 interoperable address (version 1, EIP-155 chain): used by ENSIP-25 and ENSIP-31.
export function interop(chainId: number, address?: Address): Hex {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = "0" + ref;
  const target = address ? address.toLowerCase().slice(2) : "";
  return `0x0001` + `0000` + (ref.length / 2).toString(16).padStart(2, "0") + ref + (target.length / 2).toString(16).padStart(2, "0") + target as Hex;
}

/// Every Permissioned Resolver role and its admin role (bit positions from the ENSv2 docs).
const ROLE_BITS = [0n, 4n, 8n, 12n, 16n, 20n, 24n, 28n, 120n, 124n];
export const ALL_RESOLVER_ROLES = ROLE_BITS.reduce((acc, b) => acc | (1n << b) | (1n << (b + 128n)), 0n);

export const resolverAbi = parseAbi([
  "function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)",
  "function setText(bytes name, string key, string value)",
  "function setAddress(bytes name, uint256 coinType, bytes value)",
  "function setData(bytes name, string key, bytes value)",
  "function grantSetterRoles(bytes setter, address account)",
  "error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)",
]);
export const factoryAbi = parseAbi(["function deployProxy(address implementation, uint256 salt, bytes data) returns (address)"]);
export const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) view returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
]);
export const registryAbi = parseAbi(["function getResolver(string label) view returns (address)"]);
export const identityAbi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
]);

export const resolverSalt = (owner: Address) =>
  BigInt(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "uint256" }], [keccak256(stringToHex("OwnedResolver")), owner, 0n])));

/// ENSIP-28 consent: the listed account signs that it belongs to `name` until `expiresAt`.
export const consentTypes = {
  Consent: [
    { name: "node", type: "bytes32" },
    { name: "accountChainId", type: "uint256" },
    { name: "account", type: "address" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;
export const consentDomain = (chainId: number) => ({ name: "ENS Name Owned Accounts", version: "1", chainId });

export const accountsValue = (accounts: Address[]) => concat(accounts.map((a) => pad(a, { size: 32 })));
export const proofValue = (expiresAt: bigint, signature: Hex) =>
  encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expiresAt, signature]);
