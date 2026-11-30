import assert from "node:assert/strict";
import test from "node:test";

import { bytesToBech32 } from "@qorechain/sdk";
import type {
  QorexEip1193Provider,
  QorexKey,
  QorexNativeProvider,
} from "@qorechain/qorex-types";

import {
  classifyQorexError,
  connectQorexWallet,
  detectQorexAvailability,
  EXPECTED_EVM_CHAIN_ID,
  EXPECTED_NATIVE_CHAIN_ID,
  parseEvmChainId,
  QorexWalletError,
  refreshQorexSession,
  subscribeQorexEvents,
} from "../src/lib/qorexWallet.js";

const QOR_ADDR_1 = bytesToBech32(new Uint8Array(20).fill(1), "qor");
const QOR_ADDR_2 = bytesToBech32(new Uint8Array(20).fill(2), "qor");
const EVM_ADDR_1 = "0x1111111111111111111111111111111111111111";
const EVM_ADDR_2 = "0x2222222222222222222222222222222222222222";

function makeKey(bech32Address: string): QorexKey {
  return {
    name: "QoreX",
    algo: "secp256k1",
    pubKey: new Array(33).fill(2),
    address: new Array(20).fill(1),
    bech32Address,
    isNanoLedger: false,
  };
}

function createMockNativeProvider(overrides: {
  capabilities?: string[];
  enableError?: unknown;
  keyAddress?: string;
  listedAddresses?: string[];
  activeIndex?: number;
  listAccountsError?: unknown;
  getKeyError?: unknown;
} = {}): {
  provider: QorexNativeProvider;
  calls: string[];
} {
  const calls: string[] = [];
  const provider: QorexNativeProvider = {
    isQoreX: true,
    capabilities: overrides.capabilities ?? ["listAccounts", "signAndBroadcast"],
    async enable(chainId: string) {
      calls.push(`enable:${chainId}`);
      if (overrides.enableError !== undefined) {
        throw overrides.enableError;
      }
      return null;
    },
    async getKey(chainId: string) {
      calls.push(`getKey:${chainId}`);
      if (overrides.getKeyError !== undefined) {
        throw overrides.getKeyError;
      }
      return makeKey(overrides.keyAddress ?? QOR_ADDR_1);
    },
    async signDirect() {
      calls.push("signDirect");
      throw new Error("signDirect must not be called in Phase 2");
    },
    async signAndBroadcast() {
      calls.push("signAndBroadcast");
      throw new Error("signAndBroadcast must not be called in Phase 2");
    },
    async signArbitrary() {
      calls.push("signArbitrary");
      throw new Error("signArbitrary must not be called in Phase 2");
    },
    async experimentalSuggestChain() {
      calls.push("experimentalSuggestChain");
      return null;
    },
    async connectProof() {
      throw new Error("connectProof must not be called");
    },
    async executeTransfer() {
      throw new Error("executeTransfer must not be called");
    },
    async executeRequest() {
      throw new Error("executeRequest must not be called");
    },
    async listAccounts() {
      calls.push("listAccounts");
      if (overrides.listAccountsError !== undefined) {
        throw overrides.listAccountsError;
      }
      const addrs = overrides.listedAddresses ?? [QOR_ADDR_1];
      return {
        accounts: addrs.map((address, index) => ({
          index,
          label: `Account ${index + 1}`,
          address,
        })),
        activeIndex: overrides.activeIndex ?? 0,
      };
    },
  };
  return { provider, calls };
}

function createMockEvmProvider(initial: {
  chainIdHex?: unknown;
  accounts?: string[];
  requestAccountsError?: unknown;
} = {}): {
  provider: QorexEip1193Provider;
  state: { chainIdHex: unknown; accounts: string[] };
  methods: string[];
  emit: (event: string, ...args: unknown[]) => void;
  listenerCount: (event: string) => number;
} {
  const state = {
    chainIdHex: initial.chainIdHex ?? "0x2648",
    accounts: initial.accounts ?? [EVM_ADDR_1],
  };
  const methods: string[] = [];
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  const provider: QorexEip1193Provider = {
    isQoreX: true,
    async request({ method }) {
      methods.push(method);
      if (method === "eth_chainId") {
        return state.chainIdHex;
      }
      if (method === "eth_accounts") {
        return state.accounts;
      }
      if (method === "eth_requestAccounts") {
        if (initial.requestAccountsError !== undefined) {
          throw initial.requestAccountsError;
        }
        return state.accounts;
      }
      throw new Error(`Unexpected EVM method in Phase 2: ${method}`);
    },
    on(event, listener) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
    },
    removeListener(event, listener) {
      listeners.get(event)?.delete(listener);
    },
  };

  return {
    provider,
    state,
    methods,
    emit(event, ...args) {
      for (const fn of listeners.get(event) ?? []) {
        fn(...args);
      }
    },
    listenerCount(event) {
      return listeners.get(event)?.size ?? 0;
    },
  };
}

test("parseEvmChainId strictly accepts valid positive safe chain IDs and rejects malformed inputs", () => {
  assert.equal(parseEvmChainId("0x2648"), 9800);
  assert.equal(parseEvmChainId("0X2649"), 9801);
  assert.equal(parseEvmChainId("9800"), 9800);
  assert.equal(parseEvmChainId(9800), 9800);

  assert.equal(parseEvmChainId("12abc"), null);
  assert.equal(parseEvmChainId("0x12zz"), null);
  assert.equal(parseEvmChainId("0x"), null);
  assert.equal(parseEvmChainId(""), null);
  assert.equal(parseEvmChainId("0"), null);
  assert.equal(parseEvmChainId("-1"), null);
  assert.equal(parseEvmChainId("1.5"), null);
  assert.equal(parseEvmChainId(0), null);
  assert.equal(parseEvmChainId(1.5), null);
  assert.equal(parseEvmChainId(Number.NaN), null);
  assert.equal(parseEvmChainId("0x20000000000000"), null);
  assert.equal(parseEvmChainId(Number.MAX_SAFE_INTEGER + 1), null);
});

test("provider unavailable returns installed=false and connect throws NOT_INSTALLED", async () => {
  const availability = await detectQorexAvailability({
    isQorexInstalled: () => false,
    getQorexNative: () => undefined,
    discoverQorexEip1193: async () => undefined,
  });

  assert.equal(availability.installed, false);
  assert.equal(availability.hasNative, false);
  assert.equal(availability.hasEvm, false);

  await assert.rejects(
    () =>
      connectQorexWallet({
        deps: {
          isQorexInstalled: () => false,
          getQorexNative: () => undefined,
          discoverQorexEip1193: async () => undefined,
        },
      }),
    (err: unknown) =>
      err instanceof QorexWalletError && err.code === "NOT_INSTALLED",
  );
});

test("connection rejected returns USER_REJECTED without leaking raw provider payloads", async () => {
  const secretLeak = "raw-secret-mnemonic-or-internal-payload";
  const native = createMockNativeProvider({
    enableError: { code: 4001, message: `User rejected: ${secretLeak}` },
  });

  await assert.rejects(
    () =>
      connectQorexWallet({
        deps: {
          isQorexInstalled: () => true,
          getQorexNative: () => native.provider,
          discoverQorexEip1193: async () => undefined,
        },
      }),
    (err: unknown) => {
      assert.ok(err instanceof QorexWalletError);
      assert.equal(err.code, "USER_REJECTED");
      assert.equal(err.message.includes(secretLeak), false);
      return true;
    },
  );

  const generic = classifyQorexError(new Error(`sensitive:${secretLeak}`));
  assert.equal(generic.code, "CONNECTION_FAILED");
  assert.equal(generic.message.includes(secretLeak), false);
});

test("wrong EVM network is flagged without silent switching and native remains separate/unverified", async () => {
  const native = createMockNativeProvider();
  const evm = createMockEvmProvider({ chainIdHex: "0x2649" }); // 9801 mainnet

  const { snapshot } = await connectQorexWallet({
    deps: {
      isQorexInstalled: () => true,
      getQorexNative: () => native.provider,
      discoverQorexEip1193: async () => evm.provider,
      getPqcStatus: async () => ({ registered: false }),
    },
  });

  assert.equal(snapshot.evmChainId, 9801);
  assert.equal(snapshot.evmNetworkStatus, "wrong_network");
  assert.equal(snapshot.evmChainVerified, false);
  assert.equal(snapshot.nativeNetworkStatus, "unverified");
  assert.equal(snapshot.nativeChainVerified, false);
  assert.equal(snapshot.overallNetworkStatus, "wrong_network");
  assert.equal(snapshot.wrongNetwork, true);
  assert.ok(snapshot.networkWarning?.includes("9801"));
  assert.equal(evm.methods.includes("wallet_switchEthereumChain"), false);
});

test("native-only connection never falsely marks Diana Testnet verified", async () => {
  const native = createMockNativeProvider();

  const { snapshot } = await connectQorexWallet({
    deps: {
      isQorexInstalled: () => true,
      getQorexNative: () => native.provider,
      discoverQorexEip1193: async () => undefined,
      getPqcStatus: async () => ({ registered: true }),
    },
  });

  assert.equal(snapshot.qorAddress, QOR_ADDR_1);
  assert.equal(snapshot.nativeChainRequested, EXPECTED_NATIVE_CHAIN_ID);
  assert.equal(snapshot.nativeNetworkStatus, "unverified");
  assert.equal(snapshot.nativeChainVerified, false);
  assert.equal(snapshot.evmNetworkStatus, "unavailable");
  assert.equal(snapshot.overallNetworkStatus, "unverified");
  assert.equal(snapshot.wrongNetwork, false);
});

test("successful Diana Testnet connection verifies EVM 9800 separately and never signs or broadcasts", async () => {
  const native = createMockNativeProvider({
    capabilities: ["listAccounts", "signAndBroadcast"],
    keyAddress: QOR_ADDR_1,
  });
  const evm = createMockEvmProvider({
    chainIdHex: "0x2648",
    accounts: [EVM_ADDR_1],
  });

  const { snapshot } = await connectQorexWallet({
    deps: {
      isQorexInstalled: () => true,
      getQorexNative: () => native.provider,
      discoverQorexEip1193: async () => evm.provider,
      getPqcStatus: async () => {
        throw new Error("RPC down");
      },
    },
  });

  assert.equal(snapshot.qorAddress, QOR_ADDR_1);
  assert.equal(snapshot.evmAddress, EVM_ADDR_1);
  assert.equal(snapshot.evmChainId, EXPECTED_EVM_CHAIN_ID);
  assert.equal(snapshot.evmNetworkStatus, "verified");
  assert.equal(snapshot.evmChainVerified, true);
  assert.equal(snapshot.nativeNetworkStatus, "unverified");
  assert.equal(snapshot.nativeChainVerified, false);
  assert.equal(snapshot.overallNetworkStatus, "partial");
  assert.equal(snapshot.wrongNetwork, false);
  assert.equal(snapshot.signAndBroadcastSupported, true);
  // Failed PQC status lookup remains null (never falsely true or false).
  assert.equal(snapshot.pqcRegistered, null);

  assert.equal(native.calls.includes("signAndBroadcast"), false);
  assert.equal(native.calls.includes("signDirect"), false);
  assert.equal(evm.methods.includes("eth_sendTransaction"), false);
});

test("refreshQorexSession updates changed accounts and clears disconnected/unverified native accounts", async () => {
  const native = createMockNativeProvider({
    capabilities: ["listAccounts", "signAndBroadcast"],
    listedAddresses: [QOR_ADDR_1, QOR_ADDR_2],
    activeIndex: 0,
  });
  const evm = createMockEvmProvider({
    chainIdHex: "0x2648",
    accounts: [EVM_ADDR_1],
  });

  const initial = await connectQorexWallet({
    deps: {
      isQorexInstalled: () => true,
      getQorexNative: () => native.provider,
      discoverQorexEip1193: async () => evm.provider,
      getPqcStatus: async () => ({ registered: true }),
    },
  });

  // Switch active account on both EVM and native listAccounts.
  evm.state.accounts = [EVM_ADDR_2];
  native.provider.listAccounts = async () => ({
    accounts: [
      { index: 0, label: "A1", address: QOR_ADDR_1 },
      { index: 1, label: "A2", address: QOR_ADDR_2 },
    ],
    activeIndex: 1,
  });

  const updated = await refreshQorexSession({
    availability: initial.availability,
    current: initial.snapshot,
    deps: {
      getPqcStatus: async (addr) => ({ registered: addr === QOR_ADDR_2 }),
    },
  });

  assert.ok(updated);
  assert.equal(updated.evmAddress, EVM_ADDR_2);
  assert.equal(updated.qorAddress, QOR_ADDR_2);
  assert.equal(updated.nativeAccountStatus, "connected");
  assert.equal(updated.pqcRegistered, true);

  // If EVM disconnects (returns []) while native Diana stays healthy, only EVM becomes unavailable.
  evm.state.accounts = [];
  const evmClearedOnly = await refreshQorexSession({
    availability: initial.availability,
    current: updated,
    deps: {
      getPqcStatus: async () => ({ registered: true }),
    },
  });
  assert.ok(evmClearedOnly);
  assert.equal(evmClearedOnly.qorAddress, QOR_ADDR_2);
  assert.equal(evmClearedOnly.nativeAccountStatus, "connected");
  assert.equal(evmClearedOnly.evmAddress, null);
  assert.equal(evmClearedOnly.evmNetworkStatus, "unavailable");

  // If EVM-only disconnects (returns []), session returns null (no stale account).
  const evmOnlyDisconnected = await refreshQorexSession({
    availability: {
      ...initial.availability,
      hasNative: false,
      nativeProvider: undefined,
    },
    current: {
      ...updated,
      qorAddress: null,
      nativeAccountStatus: "unavailable",
    },
  });
  assert.equal(evmOnlyDisconnected, null);

  // Explicit manual refresh without listAccounts marks native unverified (never retains unverified silently).
  evm.state.accounts = [EVM_ADDR_2];
  const noListNative = createMockNativeProvider({
    capabilities: ["signAndBroadcast"],
  });
  const unverifiedRefresh = await refreshQorexSession({
    availability: {
      ...initial.availability,
      nativeProvider: noListNative.provider,
    },
    current: updated,
    refreshNativeFromKeystore: false,
    trigger: "manual",
  });
  assert.ok(unverifiedRefresh);
  assert.equal(unverifiedRefresh.qorAddress, null);
  assert.equal(unverifiedRefresh.nativeAccountStatus, "unverified");
  assert.equal(unverifiedRefresh.evmAddress, EVM_ADDR_2);
});

test("subscribeQorexEvents delivers EVM, keystore, and focus events and cleans up listeners", () => {
  const evm = createMockEvmProvider();
  const windowListeners = new Map<string, Set<() => void>>();
  const fakeWin: Pick<Window, "addEventListener" | "removeEventListener"> = {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(listener as () => void);
    },
    removeEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
    ) {
      windowListeners.get(type)?.delete(listener as () => void);
    },
  };

  const log: string[] = [];
  const unsubscribe = subscribeQorexEvents(
    evm.provider,
    {
      onAccountsChanged: (accounts) => log.push(`accounts:${accounts.join(",")}`),
      onChainChanged: (chainId) => log.push(`chain:${chainId}`),
      onNativeKeystoreChange: () => log.push("keystore"),
      onWindowFocus: () => log.push("focus"),
    },
    fakeWin,
  );

  assert.equal(evm.listenerCount("accountsChanged"), 1);
  assert.equal(evm.listenerCount("chainChanged"), 1);
  assert.equal(windowListeners.get("qorex_keystorechange")?.size, 1);
  assert.equal(windowListeners.get("focus")?.size, 1);

  evm.emit("accountsChanged", [EVM_ADDR_2]);
  evm.emit("chainChanged", "0x2649");
  for (const fn of windowListeners.get("qorex_keystorechange") ?? []) fn();
  for (const fn of windowListeners.get("focus") ?? []) fn();

  assert.deepEqual(log, [
    `accounts:${EVM_ADDR_2}`,
    "chain:0x2649",
    "keystore",
    "focus",
  ]);

  unsubscribe();
  assert.equal(evm.listenerCount("accountsChanged"), 0);
  assert.equal(evm.listenerCount("chainChanged"), 0);
  assert.equal(windowListeners.get("qorex_keystorechange")?.size, 0);
  assert.equal(windowListeners.get("focus")?.size, 0);
});

test("connectQorexWallet preserves native Diana session if EVM connection rejects or fails", async () => {
  const native = createMockNativeProvider({
    capabilities: ["listAccounts", "signAndBroadcast"],
    keyAddress: QOR_ADDR_1,
  });
  const rejectingEvm: QorexEip1193Provider = {
    request: async ({ method }) => {
      if (method === "eth_requestAccounts") {
        throw Object.assign(new Error("User rejected EVM connection"), { code: 4001 });
      }
      return "0x2648";
    },
  };

  const { snapshot } = await connectQorexWallet({
    deps: {
      isQorexInstalled: () => true,
      getQorexNative: () => native.provider,
      discoverQorexEip1193: async () => rejectingEvm,
      getPqcStatus: async () => ({ registered: true }),
    },
  });

  assert.equal(snapshot.qorAddress, QOR_ADDR_1);
  assert.equal(snapshot.nativeAccountStatus, "connected");
  assert.equal(snapshot.nativeChainRequested, EXPECTED_NATIVE_CHAIN_ID);
  assert.equal(snapshot.evmAddress, null);
  assert.equal(snapshot.evmNetworkStatus, "unavailable");
  assert.equal(snapshot.wrongNetwork, false);

  // If no native account exists, an EVM rejection must still fail with USER_REJECTED.
  await assert.rejects(
    () =>
      connectQorexWallet({
        deps: {
          isQorexInstalled: () => true,
          getQorexNative: () => undefined,
          discoverQorexEip1193: async () => rejectingEvm,
        },
      }),
    (err: unknown) =>
      err instanceof QorexWalletError && err.code === "USER_REJECTED",
  );
});

test("passive window focus preserves active native Diana session when listAccounts is absent, empty, or throws", async () => {
  // 1. Native-only without listAccounts capability.
  const noListNative = createMockNativeProvider({
    capabilities: ["signAndBroadcast"],
    keyAddress: QOR_ADDR_1,
  });
  const nativeOnlySession = await connectQorexWallet({
    deps: {
      isQorexInstalled: () => true,
      getQorexNative: () => noListNative.provider,
      discoverQorexEip1193: async () => undefined,
      getPqcStatus: async () => ({ registered: true }),
    },
  });

  const focusNoList = await refreshQorexSession({
    availability: nativeOnlySession.availability,
    current: nativeOnlySession.snapshot,
    refreshNativeFromKeystore: false,
    trigger: "focus",
    deps: {
      getQorexNative: () => noListNative.provider,
      getPqcStatus: async () => ({ registered: true }),
    },
  });
  assert.ok(focusNoList);
  assert.equal(focusNoList.qorAddress, QOR_ADDR_1);
  assert.equal(focusNoList.nativeAccountStatus, "connected");
  assert.equal(focusNoList.nativeChainRequested, EXPECTED_NATIVE_CHAIN_ID);

  // 2. listAccounts temporarily returns empty accounts during passive focus.
  const emptyListNative = createMockNativeProvider({
    capabilities: ["listAccounts", "signAndBroadcast"],
    keyAddress: QOR_ADDR_1,
    listedAddresses: [],
  });
  const focusEmptyList = await refreshQorexSession({
    availability: {
      ...nativeOnlySession.availability,
      nativeProvider: emptyListNative.provider,
    },
    current: nativeOnlySession.snapshot,
    trigger: "focus",
    deps: {
      getQorexNative: () => emptyListNative.provider,
      getPqcStatus: async () => ({ registered: true }),
    },
  });
  assert.ok(focusEmptyList);
  assert.equal(focusEmptyList.qorAddress, QOR_ADDR_1);
  assert.equal(focusEmptyList.nativeAccountStatus, "connected");

  // 3. listAccounts throws temporarily during passive focus or evm_event.
  const throwingListNative = createMockNativeProvider({
    capabilities: ["listAccounts", "signAndBroadcast"],
    keyAddress: QOR_ADDR_1,
  });
  throwingListNative.provider.listAccounts = async () => {
    throw new Error("Transient focus bridge timeout");
  };
  for (const trigger of ["focus", "evm_event"] as const) {
    const focusThrowList = await refreshQorexSession({
      availability: {
        ...nativeOnlySession.availability,
        nativeProvider: throwingListNative.provider,
      },
      current: nativeOnlySession.snapshot,
      trigger,
      deps: {
        getQorexNative: () => throwingListNative.provider,
        getPqcStatus: async () => ({ registered: true }),
      },
    });
    assert.ok(focusThrowList);
    assert.equal(focusThrowList.qorAddress, QOR_ADDR_1);
    assert.equal(focusThrowList.nativeAccountStatus, "connected");
  }
});

test("EVM empty accounts, EVM errors, and accountsChanged([]) never disconnect an active native Diana session", async () => {
  const native = createMockNativeProvider({
    capabilities: ["signAndBroadcast"],
    keyAddress: QOR_ADDR_1,
  });
  const evm = createMockEvmProvider({
    chainIdHex: "0x2648",
    accounts: [EVM_ADDR_1],
  });
  const initial = await connectQorexWallet({
    deps: {
      isQorexInstalled: () => true,
      getQorexNative: () => native.provider,
      discoverQorexEip1193: async () => evm.provider,
      getPqcStatus: async () => ({ registered: true }),
    },
  });

  // 1. EVM eth_accounts returns [] on focus while native is active.
  evm.state.accounts = [];
  const afterEmptyEvm = await refreshQorexSession({
    availability: initial.availability,
    current: initial.snapshot,
    trigger: "focus",
    deps: {
      getQorexNative: () => native.provider,
      getPqcStatus: async () => ({ registered: true }),
    },
  });
  assert.ok(afterEmptyEvm);
  assert.equal(afterEmptyEvm.qorAddress, QOR_ADDR_1);
  assert.equal(afterEmptyEvm.nativeAccountStatus, "connected");
  assert.equal(afterEmptyEvm.evmAddress, null);
  assert.equal(afterEmptyEvm.evmNetworkStatus, "unavailable");

  // 2. EVM provider throws while native is active.
  const failingEvm: QorexEip1193Provider = {
    request: async () => {
      throw new Error("EVM RPC error");
    },
  };
  const afterThrowingEvm = await refreshQorexSession({
    availability: { ...initial.availability, evmProvider: failingEvm },
    current: initial.snapshot,
    trigger: "focus",
    deps: {
      getQorexNative: () => native.provider,
      getPqcStatus: async () => ({ registered: true }),
    },
  });
  assert.ok(afterThrowingEvm);
  assert.equal(afterThrowingEvm.qorAddress, QOR_ADDR_1);
  assert.equal(afterThrowingEvm.nativeAccountStatus, "connected");
  assert.equal(afterThrowingEvm.evmAddress, null);
  assert.equal(afterThrowingEvm.evmNetworkStatus, "unavailable");

  // 3. EVM accountsChanged([]) event delivered via subscribeQorexEvents preserves active native.
  let latestSnapshot: typeof initial.snapshot | null = initial.snapshot;
  evm.state.accounts = [EVM_ADDR_1];
  const unsub = subscribeQorexEvents(evm.provider, {
    onAccountsChanged: (accounts) => {
      if (accounts.length === 0 && !latestSnapshot?.qorAddress) {
        latestSnapshot = null;
        return;
      }
      void refreshQorexSession({
        availability: initial.availability,
        current: latestSnapshot!,
        trigger: "evm_event",
        forceClearEvm: accounts.length === 0,
        deps: {
          getQorexNative: () => native.provider,
          getPqcStatus: async () => ({ registered: true }),
        },
      }).then((next) => {
        latestSnapshot = next;
      });
    },
    onChainChanged: () => {},
    onNativeKeystoreChange: () => {},
    onWindowFocus: () => {},
  });

  evm.emit("accountsChanged", []);
  await new Promise((r) => setTimeout(r, 0));
  unsub();

  assert.ok(latestSnapshot);
  assert.equal(latestSnapshot.qorAddress, QOR_ADDR_1);
  assert.equal(latestSnapshot.nativeAccountStatus, "connected");
  assert.equal(latestSnapshot.evmAddress, null);
  assert.equal(latestSnapshot.evmNetworkStatus, "unavailable");
});

test("genuine native account removal or failed keystore verification clears cached native session", async () => {
  const native = createMockNativeProvider({
    capabilities: ["listAccounts", "signAndBroadcast"],
    keyAddress: QOR_ADDR_1,
    listedAddresses: [QOR_ADDR_1],
  });
  const initial = await connectQorexWallet({
    deps: {
      isQorexInstalled: () => true,
      getQorexNative: () => native.provider,
      discoverQorexEip1193: async () => undefined,
      getPqcStatus: async () => ({ registered: true }),
    },
  });

  // 1. Explicit keystore_change when listAccounts shows empty/removed account -> disconnects (null).
  native.provider.listAccounts = async () => ({ accounts: [], activeIndex: 0 });
  const removedOnKeystore = await refreshQorexSession({
    availability: initial.availability,
    current: initial.snapshot,
    refreshNativeFromKeystore: true,
    trigger: "keystore_change",
    deps: { getQorexNative: () => native.provider },
  });
  assert.equal(removedOnKeystore, null);

  // 2. Explicit keystore_change without listAccounts when getKey fails -> never retains cached address.
  const noListLocked = createMockNativeProvider({
    capabilities: ["signAndBroadcast"],
    enableError: undefined,
  });
  noListLocked.provider.getKey = async () => {
    throw new Error("Wallet locked");
  };
  const lockedKeystore = await refreshQorexSession({
    availability: {
      ...initial.availability,
      nativeProvider: noListLocked.provider,
    },
    current: initial.snapshot,
    refreshNativeFromKeystore: true,
    trigger: "keystore_change",
    deps: { getQorexNative: () => noListLocked.provider },
  });
  assert.equal(lockedKeystore, null);

  // 3. Explicit manual refresh when listAccounts reports empty accounts -> returns null.
  const emptyManual = await refreshQorexSession({
    availability: initial.availability,
    current: initial.snapshot,
    trigger: "manual",
    deps: { getQorexNative: () => native.provider },
  });
  assert.equal(emptyManual, null);

  // 4. Even on passive focus, if native provider itself is gone -> returns null.
  const providerGoneOnFocus = await refreshQorexSession({
    availability: initial.availability,
    current: initial.snapshot,
    trigger: "focus",
    deps: { getQorexNative: () => undefined },
  });
  assert.equal(providerGoneOnFocus, null);
});
