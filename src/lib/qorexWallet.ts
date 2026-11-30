import {
  discoverQorexEip1193,
  getQorexNative,
  hasCapability,
  isQorexInstalled,
  QORECHAIN_TESTNET_CHAIN_ID,
  QORECHAIN_TESTNET_EVM_CHAIN_ID,
  QOREX_DOWNLOAD_URLS,
  QOREX_RDNS,
  type QorexEip1193Provider,
  type QorexKey,
  type QorexNativeProvider,
} from "@qorechain/qorex-types";
import {
  getPqcStatus,
  isValidBech32,
  isValidEvmAddress,
  toChecksumAddress,
  type QoreChainClient,
} from "@qorechain/sdk";

function toHexChainId(chainId: number): `0x${string}` {
  return `0x${chainId.toString(16)}`;
}

export const EXPECTED_NATIVE_CHAIN_ID = QORECHAIN_TESTNET_CHAIN_ID;
export const EXPECTED_EVM_CHAIN_ID = QORECHAIN_TESTNET_EVM_CHAIN_ID;
export const EXPECTED_EVM_CHAIN_ID_HEX = toHexChainId(EXPECTED_EVM_CHAIN_ID);
export const EXPECTED_QOREX_RDNS = QOREX_RDNS;
export { QOREX_DOWNLOAD_URLS };

export type QorexWalletErrorCode =
  | "NOT_INSTALLED"
  | "USER_REJECTED"
  | "UNSUPPORTED_NETWORK"
  | "INVALID_ACCOUNT"
  | "CONNECTION_FAILED";

export type EvmNetworkStatus =
  | "verified"
  | "wrong_network"
  | "unverified"
  | "unavailable";

export type NativeNetworkStatus = "unverified" | "unavailable";

export type NativeAccountStatus = "connected" | "unverified" | "unavailable";

export type OverallNetworkStatus =
  | "verified"
  | "partial"
  | "wrong_network"
  | "unverified";

/**
 * Typed error for QoreX availability, user rejection, and network validation failures.
 */
export class QorexWalletError extends Error {
  readonly code: QorexWalletErrorCode;

  constructor(code: QorexWalletErrorCode, message: string) {
    super(message);
    this.name = "QorexWalletError";
    this.code = code;
  }
}

export interface QorexAvailability {
  installed: boolean;
  hasNative: boolean;
  hasEvm: boolean;
  signAndBroadcastSupported: boolean;
  nativeProvider?: QorexNativeProvider;
  evmProvider?: QorexEip1193Provider;
}

export interface QorexConnectionSnapshot {
  qorAddress: string | null;
  evmAddress: string | null;
  nativeAccountStatus: NativeAccountStatus;
  nativeChainRequested: typeof EXPECTED_NATIVE_CHAIN_ID | null;
  nativeNetworkStatus: NativeNetworkStatus;
  nativeChainVerified: boolean;
  evmChainId: number | null;
  evmChainIdHex: string | null;
  evmNetworkStatus: EvmNetworkStatus;
  evmChainVerified: boolean;
  overallNetworkStatus: OverallNetworkStatus;
  wrongNetwork: boolean;
  networkWarning: string | null;
  signAndBroadcastSupported: boolean;
  pqcRegistered: boolean | null;
}

export interface QorexDiscoveryDeps {
  isQorexInstalled?: () => boolean;
  getQorexNative?: () => QorexNativeProvider | undefined;
  discoverQorexEip1193?: (opts?: {
    timeoutMs?: number;
  }) => Promise<QorexEip1193Provider | undefined>;
  getPqcStatus?: (address: string) => Promise<{ registered: boolean }>;
  timeoutMs?: number;
}

export interface QorexEventHandlers {
  onAccountsChanged: (accounts: string[]) => void;
  onChainChanged: (chainIdHex: string) => void;
  onNativeKeystoreChange: () => void;
  onWindowFocus: () => void;
}

const HEX_CHAIN_ID_RE = /^0[xX][0-9a-fA-F]+$/;
const DEC_CHAIN_ID_RE = /^[0-9]+$/;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Strictly parses an EIP-1193 chain ID (`"0x2648"`, `"9800"`, or safe positive integer).
 * Rejects malformed strings (e.g. `"12abc"`), invalid hex, non-positive values, and unsafe integers.
 */
export function parseEvmChainId(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) return null;

  if (HEX_CHAIN_ID_RE.test(trimmed)) {
    const big = BigInt(trimmed);
    if (big <= 0n || big > MAX_SAFE_BIGINT) return null;
    return Number(big);
  }

  if (DEC_CHAIN_ID_RE.test(trimmed)) {
    const big = BigInt(trimmed);
    if (big <= 0n || big > MAX_SAFE_BIGINT) return null;
    return Number(big);
  }

  return null;
}

/**
 * Formats a `qor1…` or `0x…` address for compact UI display.
 */
export function truncateAddress(
  address: string,
  startChars = 10,
  endChars = 6,
): string {
  if (address.length <= startChars + endChars + 3) {
    return address;
  }
  return `${address.slice(0, startChars)}…${address.slice(-endChars)}`;
}

/**
 * Classifies wallet provider errors into safe, generic messages without exposing
 * raw provider strings or potentially sensitive payloads.
 */
export function classifyQorexError(err: unknown): QorexWalletError {
  if (err instanceof QorexWalletError) {
    return err;
  }
  const obj =
    typeof err === "object" && err !== null
      ? (err as Record<string, unknown>)
      : null;
  const code = obj?.code;
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof obj?.message === "string"
        ? obj.message
        : "";

  if (
    code === 4001 ||
    /user rejected|rejected by user|user denied|denied|cancelled|canceled/i.test(
      rawMessage,
    )
  ) {
    return new QorexWalletError(
      "USER_REJECTED",
      "QoreX connection request was rejected.",
    );
  }

  if (
    code === 4902 ||
    /unsupported chain|unrecognized chain/i.test(rawMessage)
  ) {
    return new QorexWalletError(
      "UNSUPPORTED_NETWORK",
      `QoreX reported an unrecognized or unsupported network for ${EXPECTED_NATIVE_CHAIN_ID} (EVM ${EXPECTED_EVM_CHAIN_ID}).`,
    );
  }

  return new QorexWalletError(
    "CONNECTION_FAILED",
    "Unable to connect to QoreX wallet. Please unlock QoreX and try again.",
  );
}

/**
 * Evaluates Native and EVM Diana Testnet verification independently.
 * - EVM lane is verified only when `eth_chainId` strictly parses to 9800 (`0x2648`).
 * - Native lane remains `"unverified"` because `QorexNativeProvider` in
 *   `@qorechain/qorex-types` exposes no active-network query API.
 */
export function evaluateDianaNetworkStatus(params: {
  hasEvmProvider: boolean;
  evmChainId: number | null;
  hasNativeAccount: boolean;
}): {
  nativeNetworkStatus: NativeNetworkStatus;
  nativeChainVerified: boolean;
  evmNetworkStatus: EvmNetworkStatus;
  evmChainVerified: boolean;
  overallNetworkStatus: OverallNetworkStatus;
  wrongNetwork: boolean;
  networkWarning: string | null;
} {
  const { hasEvmProvider, evmChainId, hasNativeAccount } = params;

  const nativeNetworkStatus: NativeNetworkStatus = hasNativeAccount
    ? "unverified"
    : "unavailable";
  const nativeChainVerified = false;

  let evmNetworkStatus: EvmNetworkStatus;
  if (!hasEvmProvider) {
    evmNetworkStatus = "unavailable";
  } else if (evmChainId === null) {
    evmNetworkStatus = "unverified";
  } else if (evmChainId === EXPECTED_EVM_CHAIN_ID) {
    evmNetworkStatus = "verified";
  } else {
    evmNetworkStatus = "wrong_network";
  }

  const evmChainVerified = evmNetworkStatus === "verified";
  const wrongNetwork = evmNetworkStatus === "wrong_network";

  let overallNetworkStatus: OverallNetworkStatus;
  if (wrongNetwork) {
    overallNetworkStatus = "wrong_network";
  } else if (evmChainVerified && !hasNativeAccount) {
    overallNetworkStatus = "verified";
  } else if (evmChainVerified && hasNativeAccount) {
    overallNetworkStatus = "partial";
  } else {
    overallNetworkStatus = "unverified";
  }

  let networkWarning: string | null = null;
  if (wrongNetwork && evmChainId !== null) {
    networkWarning = `Wrong EVM network: chain ID ${evmChainId} (${toHexChainId(evmChainId)}) detected instead of Diana Testnet ${EXPECTED_EVM_CHAIN_ID} (${EXPECTED_EVM_CHAIN_ID_HEX}). Switch QoreX to Diana Testnet.`;
  } else if (evmNetworkStatus === "unverified") {
    networkWarning = `QoreX EVM chain ID could not be verified as Diana Testnet (${EXPECTED_EVM_CHAIN_ID} / ${EXPECTED_EVM_CHAIN_ID_HEX}).`;
  } else if (hasNativeAccount && !evmChainVerified) {
    networkWarning = `QoreX native provider does not expose an active chain ID query; native Diana Testnet (${EXPECTED_NATIVE_CHAIN_ID}) status is unverified.`;
  }

  return {
    nativeNetworkStatus,
    nativeChainVerified,
    evmNetworkStatus,
    evmChainVerified,
    overallNetworkStatus,
    wrongNetwork,
    networkWarning,
  };
}

/**
 * Safely checks whether QoreX is installed and discovers its native and EIP-6963 EVM providers.
 * Never triggers connection prompts or reads `window.ethereum`.
 */
export async function detectQorexAvailability(
  deps: QorexDiscoveryDeps = {},
): Promise<QorexAvailability> {
  const checkInstalled = deps.isQorexInstalled ?? isQorexInstalled;
  const getNative = deps.getQorexNative ?? getQorexNative;
  const discoverEvm = deps.discoverQorexEip1193 ?? discoverQorexEip1193;

  const nativeProvider = getNative();
  const evmProvider = await discoverEvm({ timeoutMs: deps.timeoutMs ?? 500 });
  const installed =
    checkInstalled() || Boolean(nativeProvider) || Boolean(evmProvider);

  return {
    installed,
    hasNative: Boolean(nativeProvider),
    hasEvm: Boolean(evmProvider),
    signAndBroadcastSupported: hasCapability(nativeProvider, "signAndBroadcast"),
    nativeProvider,
    evmProvider,
  };
}

async function readEvmAccountAndChain(
  evmProvider: QorexEip1193Provider,
  requestAccess: boolean,
): Promise<{
  evmAddress: string | null;
  evmChainId: number | null;
  evmChainIdHex: string | null;
}> {
  const rawChainId = await evmProvider.request({ method: "eth_chainId" });
  const evmChainId = parseEvmChainId(rawChainId);
  const evmChainIdHex = evmChainId !== null ? toHexChainId(evmChainId) : null;

  const method = requestAccess ? "eth_requestAccounts" : "eth_accounts";
  const rawAccounts = await evmProvider.request({ method });
  const accounts = Array.isArray(rawAccounts) ? rawAccounts : [];
  const first = typeof accounts[0] === "string" ? accounts[0] : null;
  const evmAddress =
    first && isValidEvmAddress(first) ? toChecksumAddress(first) : null;

  return { evmAddress, evmChainId, evmChainIdHex };
}

async function queryPqcRegistration(
  qorAddress: string | null,
  client?: QoreChainClient,
  deps?: QorexDiscoveryDeps,
): Promise<boolean | null> {
  if (!qorAddress) return null;
  try {
    if (deps?.getPqcStatus) {
      const status = await deps.getPqcStatus(qorAddress);
      return status.registered;
    }
    if (client) {
      const status = await getPqcStatus(client, qorAddress);
      return status.registered;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Connects to QoreX on explicit user action, requesting Diana Testnet access
 * without signing, broadcasting, or switching networks automatically.
 */
export async function connectQorexWallet(
  params: {
    client?: QoreChainClient;
    deps?: QorexDiscoveryDeps;
  } = {},
): Promise<{
  snapshot: QorexConnectionSnapshot;
  availability: QorexAvailability;
}> {
  const availability = await detectQorexAvailability(params.deps);
  if (
    !availability.installed ||
    (!availability.nativeProvider && !availability.evmProvider)
  ) {
    throw new QorexWalletError(
      "NOT_INSTALLED",
      "QoreX wallet extension was not detected. Install QoreX or open this app inside QoreX.",
    );
  }

  let qorAddress: string | null = null;
  let nativeChainRequested: typeof EXPECTED_NATIVE_CHAIN_ID | null = null;
  let nativeAccountStatus: NativeAccountStatus = "unavailable";

  if (availability.nativeProvider) {
    try {
      await availability.nativeProvider.enable(EXPECTED_NATIVE_CHAIN_ID);
      const key: QorexKey = await availability.nativeProvider.getKey(
        EXPECTED_NATIVE_CHAIN_ID,
      );
      if (!key?.bech32Address || !isValidBech32(key.bech32Address, "qor")) {
        throw new QorexWalletError(
          "INVALID_ACCOUNT",
          "QoreX did not return a valid Diana Testnet account.",
        );
      }
      qorAddress = key.bech32Address;
      nativeChainRequested = EXPECTED_NATIVE_CHAIN_ID;
      nativeAccountStatus = "connected";
    } catch (err) {
      throw classifyQorexError(err);
    }
  }

  let evmAddress: string | null = null;
  let evmChainId: number | null = null;
  let evmChainIdHex: string | null = null;
  let hasActiveEvmSession = Boolean(availability.evmProvider);

  if (availability.evmProvider) {
    try {
      const evmState = await readEvmAccountAndChain(
        availability.evmProvider,
        true,
      );
      evmAddress = evmState.evmAddress;
      evmChainId = evmState.evmChainId;
      evmChainIdHex = evmState.evmChainIdHex;
    } catch (err) {
      if (!qorAddress) {
        throw classifyQorexError(err);
      }
      // Native Diana account already succeeded; degrade EVM lane safely without aborting.
      hasActiveEvmSession = false;
    }
  }

  if (!qorAddress && !evmAddress) {
    throw new QorexWalletError(
      "INVALID_ACCOUNT",
      "QoreX did not return any authorized account.",
    );
  }

  const networkStatus = evaluateDianaNetworkStatus({
    hasEvmProvider: hasActiveEvmSession,
    evmChainId,
    hasNativeAccount: Boolean(qorAddress),
  });
  const pqcRegistered = await queryPqcRegistration(
    qorAddress,
    params.client,
    params.deps,
  );

  return {
    availability,
    snapshot: {
      qorAddress,
      evmAddress,
      nativeAccountStatus,
      nativeChainRequested,
      evmChainId,
      evmChainIdHex,
      ...networkStatus,
      signAndBroadcastSupported: availability.signAndBroadcastSupported,
      pqcRegistered,
    },
  };
}

export type QorexRefreshTrigger =
  | "manual"
  | "focus"
  | "evm_event"
  | "keystore_change";

/**
 * Refreshes an active QoreX session without coupling native Diana health to EVM availability.
 * Preserves an already-connected native Diana account across passive `focus` / `evm_event` refreshes
 * when the native provider remains present (whether `listAccounts` is absent or temporarily fails/empties),
 * while keeping strict re-verification on `manual` and `keystore_change` refreshes.
 */
export async function refreshQorexSession(params: {
  availability: QorexAvailability;
  current: QorexConnectionSnapshot;
  client?: QoreChainClient;
  deps?: QorexDiscoveryDeps;
  refreshNativeFromKeystore?: boolean;
  trigger?: QorexRefreshTrigger;
  forceClearEvm?: boolean;
}): Promise<QorexConnectionSnapshot | null> {
  const { availability, current } = params;
  const trigger: QorexRefreshTrigger = params.trigger ?? "manual";

  let evmAddress: string | null = null;
  let evmChainId: number | null = null;
  let evmChainIdHex: string | null = null;
  let hasActiveEvmSession =
    Boolean(availability.evmProvider) && !params.forceClearEvm;

  if (availability.evmProvider && !params.forceClearEvm) {
    try {
      const evmState = await readEvmAccountAndChain(
        availability.evmProvider,
        false,
      );
      if (current.evmAddress !== null && !evmState.evmAddress) {
        // EVM locked/disconnected: mark only EVM unavailable, never drop healthy native Diana.
        hasActiveEvmSession = false;
      } else {
        evmAddress = evmState.evmAddress;
        evmChainId = evmState.evmChainId;
        evmChainIdHex = evmState.evmChainIdHex;
      }
    } catch {
      // EVM RPC/provider failure must not abort or disconnect native Diana.
      hasActiveEvmSession = false;
    }
  }

  const activeNativeProvider = params.deps?.getQorexNative
    ? params.deps.getQorexNative()
    : typeof window !== "undefined"
      ? getQorexNative()
      : availability.nativeProvider;

  let qorAddress: string | null = null;
  let nativeChainRequested: typeof EXPECTED_NATIVE_CHAIN_ID | null = null;
  let nativeAccountStatus: NativeAccountStatus = activeNativeProvider
    ? "unverified"
    : "unavailable";

  const canPreservePassiveNative =
    (trigger === "focus" || trigger === "evm_event") &&
    current.nativeAccountStatus === "connected" &&
    Boolean(current.qorAddress) &&
    isValidBech32(current.qorAddress!, "qor");

  const preserveVerifiedNative = (): void => {
    qorAddress = current.qorAddress;
    nativeChainRequested =
      current.nativeChainRequested ?? EXPECTED_NATIVE_CHAIN_ID;
    nativeAccountStatus = "connected";
  };

  if (activeNativeProvider) {
    if (
      params.refreshNativeFromKeystore ||
      trigger === "keystore_change"
    ) {
      // Explicit keystore change: always re-query and never retain cached qorAddress on failure.
      try {
        if (hasCapability(activeNativeProvider, "listAccounts")) {
          const listed = await activeNativeProvider.listAccounts();
          const active = listed.accounts[listed.activeIndex]?.address;
          if (active && isValidBech32(active, "qor")) {
            qorAddress = active;
            nativeChainRequested = EXPECTED_NATIVE_CHAIN_ID;
            nativeAccountStatus = "connected";
          }
        } else {
          const key = await activeNativeProvider.getKey(
            EXPECTED_NATIVE_CHAIN_ID,
          );
          if (key?.bech32Address && isValidBech32(key.bech32Address, "qor")) {
            qorAddress = key.bech32Address;
            nativeChainRequested = EXPECTED_NATIVE_CHAIN_ID;
            nativeAccountStatus = "connected";
          }
        }
      } catch {
        qorAddress = null;
        nativeChainRequested = null;
        nativeAccountStatus = "unverified";
      }
    } else if (hasCapability(activeNativeProvider, "listAccounts")) {
      try {
        const listed = await activeNativeProvider.listAccounts();
        const active = listed.accounts[listed.activeIndex]?.address;
        if (active && isValidBech32(active, "qor")) {
          qorAddress = active;
          nativeChainRequested = EXPECTED_NATIVE_CHAIN_ID;
          nativeAccountStatus = "connected";
        } else if (canPreservePassiveNative) {
          preserveVerifiedNative();
        }
      } catch {
        if (canPreservePassiveNative) {
          preserveVerifiedNative();
        }
      }
    } else if (canPreservePassiveNative) {
      // Passive focus or EVM event without listAccounts: keep active native session alive.
      preserveVerifiedNative();
    }
    // Explicit manual refresh without listAccounts falls through to unverified (`qorAddress = null`).
  }

  if (!qorAddress && !evmAddress) {
    return null;
  }

  const networkStatus = evaluateDianaNetworkStatus({
    hasEvmProvider: hasActiveEvmSession,
    evmChainId,
    hasNativeAccount: Boolean(qorAddress),
  });
  const pqcRegistered = await queryPqcRegistration(
    qorAddress,
    params.client,
    params.deps,
  );

  return {
    qorAddress,
    evmAddress,
    nativeAccountStatus,
    nativeChainRequested,
    evmChainId,
    evmChainIdHex,
    ...networkStatus,
    signAndBroadcastSupported: hasCapability(
      activeNativeProvider,
      "signAndBroadcast",
    ),
    pqcRegistered,
  };
}

/**
 * Registers EVM, QoreX keystore, and window focus listeners, returning a single cleanup function.
 */
export function subscribeQorexEvents(
  evmProvider: QorexEip1193Provider | undefined,
  handlers: QorexEventHandlers,
  win: Pick<Window, "addEventListener" | "removeEventListener"> | undefined =
    typeof window !== "undefined" ? window : undefined,
): () => void {
  const onAccounts = (...args: unknown[]): void => {
    const first = args[0];
    const list = Array.isArray(first)
      ? first.filter((item): item is string => typeof item === "string")
      : [];
    handlers.onAccountsChanged(list);
  };

  const onChain = (...args: unknown[]): void => {
    const chainId = typeof args[0] === "string" ? args[0] : "";
    handlers.onChainChanged(chainId);
  };

  if (evmProvider && typeof evmProvider.on === "function") {
    evmProvider.on("accountsChanged", onAccounts);
    evmProvider.on("chainChanged", onChain);
  }

  const onKeystore = (): void => {
    handlers.onNativeKeystoreChange();
  };
  const onFocus = (): void => {
    handlers.onWindowFocus();
  };

  if (win) {
    win.addEventListener("qorex_keystorechange", onKeystore);
    win.addEventListener("focus", onFocus);
  }

  return () => {
    if (evmProvider && typeof evmProvider.removeListener === "function") {
      evmProvider.removeListener("accountsChanged", onAccounts);
      evmProvider.removeListener("chainChanged", onChain);
    }
    if (win) {
      win.removeEventListener("qorex_keystorechange", onKeystore);
      win.removeEventListener("focus", onFocus);
    }
  };
}
