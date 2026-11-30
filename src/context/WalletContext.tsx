import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { getQoreClient } from "../lib/qoreClient.js";
import {
  classifyQorexError,
  connectQorexWallet,
  detectQorexAvailability,
  refreshQorexSession,
  subscribeQorexEvents,
  type QorexAvailability,
  type QorexConnectionSnapshot,
  type QorexRefreshTrigger,
  type QorexWalletErrorCode,
} from "../lib/qorexWallet.js";

export type WalletStatus = "disconnected" | "connecting" | "connected";

export interface WalletContextValue {
  status: WalletStatus;
  availability: QorexAvailability | null;
  connection: QorexConnectionSnapshot | null;
  error: string | null;
  errorCode: QorexWalletErrorCode | null;
  connect: () => Promise<void>;
  disconnect: () => void;
  refresh: () => Promise<void>;
}

export const WalletContext = createContext<WalletContextValue | null>(null);

export function WalletProvider({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const client = useMemo(() => getQoreClient(), []);
  const [status, setStatus] = useState<WalletStatus>("disconnected");
  const [availability, setAvailability] = useState<QorexAvailability | null>(
    null,
  );
  const [connection, setConnection] =
    useState<QorexConnectionSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<QorexWalletErrorCode | null>(null);

  const connectionRef = useRef<QorexConnectionSnapshot | null>(null);
  const availabilityRef = useRef<QorexAvailability | null>(null);
  connectionRef.current = connection;
  availabilityRef.current = availability;

  // Passive provider detection only — never triggers approval prompts on mount.
  useEffect(() => {
    let cancelled = false;
    void detectQorexAvailability().then((detected) => {
      if (!cancelled) {
        setAvailability(detected);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const disconnect = useCallback((): void => {
    setConnection(null);
    setStatus("disconnected");
    setError(null);
    setErrorCode(null);
  }, []);

  const connect = useCallback(async (): Promise<void> => {
    setError(null);
    setErrorCode(null);
    setStatus("connecting");
    try {
      const result = await connectQorexWallet({ client });
      setAvailability(result.availability);
      setConnection(result.snapshot);
      setStatus("connected");
    } catch (err) {
      const classified = classifyQorexError(err);
      setConnection(null);
      setStatus("disconnected");
      setError(classified.message);
      setErrorCode(classified.code);
      const latestAvailability = await detectQorexAvailability();
      setAvailability(latestAvailability);
    }
  }, [client]);

  const runRefresh = useCallback(
    async (
      refreshNativeFromKeystore: boolean,
      trigger: QorexRefreshTrigger = "manual",
      forceClearEvm = false,
    ): Promise<void> => {
      const current = connectionRef.current;
      const avail = availabilityRef.current;
      if (!current || !avail) return;

      const updated = await refreshQorexSession({
        availability: avail,
        current,
        client,
        refreshNativeFromKeystore,
        trigger,
        forceClearEvm,
      });

      if (!updated) {
        setConnection(null);
        setStatus("disconnected");
        return;
      }
      setConnection(updated);
    },
    [client],
  );

  const refresh = useCallback(async (): Promise<void> => {
    await runRefresh(false, "manual");
  }, [runRefresh]);

  useEffect(() => {
    if (status !== "connected" || !availability) {
      return;
    }

    return subscribeQorexEvents(availability.evmProvider, {
      onAccountsChanged: (accounts) => {
        if (accounts.length === 0 && !connectionRef.current?.qorAddress) {
          disconnect();
          return;
        }
        void runRefresh(false, "evm_event", accounts.length === 0);
      },
      onChainChanged: () => {
        void runRefresh(false, "evm_event");
      },
      onNativeKeystoreChange: () => {
        void runRefresh(true, "keystore_change");
      },
      onWindowFocus: () => {
        void runRefresh(false, "focus");
      },
    });
  }, [availability, disconnect, runRefresh, status]);

  const value = useMemo<WalletContextValue>(
    () => ({
      status,
      availability,
      connection,
      error,
      errorCode,
      connect,
      disconnect,
      refresh,
    }),
    [
      availability,
      connect,
      connection,
      disconnect,
      error,
      errorCode,
      refresh,
      status,
    ],
  );

  return (
    <WalletContext.Provider value={value}>{children}</WalletContext.Provider>
  );
}
