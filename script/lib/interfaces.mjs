// ABI fragments + decoding helpers for the Ethereum Vault Connector (EVC) and
// the EVK vaults / ERC-20 tokens it forwards calls to. Kept deliberately small:
// just the verbs and events a transaction decoder needs to read.

import { Interface } from 'ethers';

// ── ERC-20 ───────────────────────────────────────────────────────────────────
export const ERC20_ABI = [
  'function transfer(address to,uint256 amount)',
  'function transferFrom(address from,address to,uint256 amount)',
  'function approve(address spender,uint256 amount)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'event Transfer(address indexed from,address indexed to,uint256 value)',
];

// ── EVC (the deployed contract these transactions target) ─────────────────────
// Every public entry point that can carry/forward calldata is included so the
// decoder can recurse into nested actions regardless of which one was used.
const EVC_ABI = [
  'function batch(tuple(address targetContract,address onBehalfOfAccount,uint256 value,bytes data)[] items)',
  'function batchRevert(tuple(address targetContract,address onBehalfOfAccount,uint256 value,bytes data)[] items)',
  'function batchSimulation(tuple(address targetContract,address onBehalfOfAccount,uint256 value,bytes data)[] items)',
  'function call(address targetContract,address onBehalfOfAccount,uint256 value,bytes data)',
  'function controlCollateral(address targetCollateral,address onBehalfOfAccount,uint256 value,bytes data)',
  'function permit(address signer,address sender,uint256 nonceNamespace,uint256 nonce,uint256 deadline,uint256 value,bytes data,bytes signature)',
  'function enableCollateral(address account,address vault)',
  'function disableCollateral(address account,address vault)',
  'function enableController(address account,address vault)',
  'function disableController(address account)',
  'function reorderCollaterals(address account,uint8 index1,uint8 index2)',
  'function setAccountOperator(address account,address operator,bool authorized)',
  'function setOperator(bytes19 addressPrefix,address operator,uint256 operatorBitField)',
  'function setLockdownMode(bytes19 addressPrefix,bool enabled)',
  'function setNonce(bytes19 addressPrefix,uint256 nonceNamespace,uint256 nonce)',
  'function requireAccountStatusCheck(address account)',
  'function requireVaultStatusCheck()',
  'function requireAccountAndVaultStatusCheck(address account)',
  'function forgiveAccountStatusCheck(address account)',
  'function forgiveVaultStatusCheck()',
  'event CallWithContext(address indexed caller,bytes19 indexed onBehalfOfAddressPrefix,address onBehalfOfAccount,address indexed targetContract,bytes4 selector)',
  'event AccountStatusCheck(address indexed account,address indexed controller)',
  'event VaultStatusCheck(address indexed vault)',
  'event CollateralStatus(address indexed account,address indexed collateral,bool enabled)',
  'event ControllerStatus(address indexed account,address indexed controller,bool enabled)',
  'event OperatorStatus(bytes19 indexed addressPrefix,address indexed operator,uint256 accountOperatorAuthorized)',
];

// ── EVK vault + common router verbs (the targets EVC forwards to) ─────────────
const VAULT_ABI = [
  'function borrow(uint256 amount,address receiver)',
  'function repay(uint256 amount,address receiver)',
  'function repayWithShares(uint256 amount,address receiver)',
  'function deposit(uint256 amount,address receiver)',
  'function mint(uint256 shares,address receiver)',
  'function withdraw(uint256 amount,address receiver,address owner)',
  'function redeem(uint256 shares,address receiver,address owner)',
  'function skim(uint256 amount,address receiver)',
  'function pullDebt(uint256 amount,address from)',
  'function liquidate(address violator,address collateral,uint256 repayAssets,uint256 minYieldBalance)',
  'function multicall(bytes[] data)',
  'function asset() view returns (address)',
  'function name() view returns (string)',
  'event Borrow(address indexed account,uint256 assets)',
  'event Repay(address indexed account,uint256 assets)',
  'event Deposit(address indexed sender,address indexed owner,uint256 assets,uint256 shares)',
  'event Withdraw(address indexed sender,address indexed receiver,address indexed owner,uint256 assets,uint256 shares)',
];

export const ERC20_INTERFACE = new Interface(ERC20_ABI);

// Order matters only for nicer event/function names on collisions; selectors are
// unique so function decoding is order-independent (see decodeCalldata).
export const DECODER_INTERFACES = [
  new Interface(EVC_ABI),
  new Interface(VAULT_ABI),
  ERC20_INTERFACE,
];

// selector (0x????????) -> ethers FunctionFragment, across all interfaces.
const SELECTOR_FRAGMENTS = new Map();
for (const iface of DECODER_INTERFACES) {
  for (const fragment of iface.fragments) {
    if (fragment.type === 'function' && fragment.selector && !SELECTOR_FRAGMENTS.has(fragment.selector)) {
      SELECTOR_FRAGMENTS.set(fragment.selector, fragment);
    }
  }
}

export const TRANSFER_TOPIC = ERC20_INTERFACE.getEvent('Transfer').topicHash.toLowerCase();
export const CALLWITHCONTEXT_TOPIC = DECODER_INTERFACES[0].getEvent('CallWithContext').topicHash.toLowerCase();

/** Decode calldata against every known interface. NOTE: ethers' parseTransaction
 *  returns `null` (it does not throw) for an unknown selector, so we must keep
 *  trying interfaces until one resolves rather than returning the first result. */
export function decodeCalldata(data, value = 0n) {
  if (!data || data === '0x') return null;
  for (const iface of DECODER_INTERFACES) {
    try {
      const parsed = iface.parseTransaction({ data, value });
      if (parsed) return parsed;
    } catch {}
  }
  return null;
}

/** Decode a log against every known interface (same null-vs-throw caveat). */
export function decodeLog(log) {
  for (const iface of DECODER_INTERFACES) {
    try {
      const parsed = iface.parseLog(log);
      if (parsed) return parsed;
    } catch {}
  }
  return null;
}

/** Resolve a 4-byte selector to a `name(types)` signature, or null if unknown. */
export function resolveSelector(selector) {
  const fragment = SELECTOR_FRAGMENTS.get((selector || '').toLowerCase());
  return fragment ? fragment.format('sighash') : null;
}
