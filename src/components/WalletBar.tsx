import { useWallet } from "../hooks/useWallet.js";
import {
  EXPECTED_EVM_CHAIN_ID,
  EXPECTED_EVM_CHAIN_ID_HEX,
  EXPECTED_NATIVE_CHAIN_ID,
  QOREX_DOWNLOAD_URLS,
  truncateAddress,
} from "../lib/qorexWallet.js";

function formatPqcRegistrationLabel(registered: boolean | null): string {
  if (registered === true) return "Registered on-chain";
  if (registered === false) return "Not registered on-chain";
  return "Unknown (unavailable)";
}

function formatEvmNetworkLabel(
  status: string,
  chainId: number | null,
  chainIdHex: string | null,
): string {
  if (status === "verified") {
    return `Verified (${EXPECTED_EVM_CHAIN_ID} / ${EXPECTED_EVM_CHAIN_ID_HEX})`;
  }
  if (status === "wrong_network" && chainId !== null) {
    return `Wrong network (${chainId}${chainIdHex ? ` / ${chainIdHex}` : ""})`;
  }
  if (status === "unverified") {
    return "Unverified";
  }
  return "Unavailable";
}

function formatNativeNetworkLabel(
  accountStatus: string,
  chainRequested: string | null,
): string {
  if (accountStatus === "connected" && chainRequested) {
    return `Requested ${chainRequested} (active chain unverified by provider)`;
  }
  if (accountStatus === "unverified") {
    return "Unverified (refresh could not verify native account)";
  }
  return "Unavailable";
}

export function WalletBar(): JSX.Element {
  const {
    status,
    availability,
    connection,
    error,
    errorCode,
    connect,
    disconnect,
    refresh,
  } = useWallet();

  const isConnected = status === "connected" && connection !== null;
  const isConnecting = status === "connecting";
  const notInstalled =
    errorCode === "NOT_INSTALLED" ||
    (availability !== null && !availability.installed);

  const statusPillClass = isConnected
    ? "qp-pill qp-pill-ok"
    : isConnecting
      ? "qp-pill qp-pill-warn"
      : "qp-pill qp-pill-idle";

  return (
    <section
      aria-label="QoreX wallet connection"
      className={`qp-card ${isConnected ? "qp-card-accent" : ""}`}
    >
      <div className="qp-card-header">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
            <h2 className="qp-card-title">QoreX Wallet Session</h2>
            <span className={statusPillClass}>
              {isConnected
                ? "Connected"
                : isConnecting
                  ? "Connecting…"
                  : "Disconnected"}
            </span>
          </div>
          <p className="qp-card-desc">
            Passive EIP-6963 &amp; QoreChain native provider discovery with independent Diana Testnet checks.
          </p>
        </div>

        <div className="qp-btn-row">
          {!isConnected ? (
            <button
              type="button"
              onClick={() => void connect()}
              disabled={isConnecting}
              className="qp-btn qp-btn-primary"
            >
              {isConnecting ? "Connecting…" : "Connect QoreX"}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void refresh()}
                className="qp-btn"
              >
                Refresh
              </button>
              <button
                type="button"
                onClick={disconnect}
                className="qp-btn"
              >
                Disconnect
              </button>
            </>
          )}
        </div>
      </div>

      {notInstalled && (
        <div className="qp-subpanel" style={{ fontSize: "0.86rem", color: "var(--text-secondary)" }}>
          QoreX browser extension was not detected.{" "}
          <a
            href={QOREX_DOWNLOAD_URLS.chrome}
            target="_blank"
            rel="noopener noreferrer"
          >
            Chrome Web Store
          </a>{" "}
          &middot;{" "}
          <a
            href={QOREX_DOWNLOAD_URLS.website}
            target="_blank"
            rel="noopener noreferrer"
          >
            QoreChain Website
          </a>
        </div>
      )}

      {isConnected && connection && (
        <div className="qp-kv-grid">
          <div className="qp-kv-item">
            <div className="qp-kv-label">
              Native Address ({EXPECTED_NATIVE_CHAIN_ID})
            </div>
            <div className="qp-kv-val">
              <code className="qp-code" title={connection.qorAddress ?? undefined}>
                {connection.qorAddress
                  ? truncateAddress(connection.qorAddress)
                  : connection.nativeAccountStatus === "unverified"
                    ? "Unverified"
                    : "Unavailable"}
              </code>
            </div>
          </div>

          <div className="qp-kv-item">
            <div className="qp-kv-label">EVM Address (EIP-6963)</div>
            <div className="qp-kv-val">
              <code className="qp-code" title={connection.evmAddress ?? undefined}>
                {connection.evmAddress
                  ? truncateAddress(connection.evmAddress, 8, 6)
                  : "Unavailable"}
              </code>
            </div>
          </div>

          <div className="qp-kv-item">
            <div className="qp-kv-label">Diana Testnet (EVM)</div>
            <div className="qp-kv-val">
              <span
                className={
                  connection.wrongNetwork
                    ? "qp-pill qp-pill-err"
                    : connection.evmChainVerified
                      ? "qp-pill qp-pill-ok"
                      : "qp-pill qp-pill-warn"
                }
              >
                {formatEvmNetworkLabel(
                  connection.evmNetworkStatus,
                  connection.evmChainId,
                  connection.evmChainIdHex,
                )}
              </span>
            </div>
          </div>

          <div className="qp-kv-item">
            <div className="qp-kv-label">Diana Testnet (Native)</div>
            <div className="qp-kv-val" style={{ color: "var(--status-warn-fg)" }}>
              {formatNativeNetworkLabel(
                connection.nativeAccountStatus,
                connection.nativeChainRequested,
              )}
            </div>
          </div>

          <div className="qp-kv-item">
            <div className="qp-kv-label">PQC Hybrid Capability (signAndBroadcast)</div>
            <div className="qp-kv-val">
              <span
                className={
                  connection.signAndBroadcastSupported
                    ? "qp-pill qp-pill-ok"
                    : "qp-pill qp-pill-err"
                }
              >
                {connection.signAndBroadcastSupported
                  ? "Available in QoreX"
                  : "Not supported"}
              </span>
            </div>
          </div>

          <div className="qp-kv-item">
            <div className="qp-kv-label">On-chain PQC Key Status</div>
            <div className="qp-kv-val">
              <span
                className={
                  connection.pqcRegistered === true
                    ? "qp-pill qp-pill-ok"
                    : connection.pqcRegistered === false
                      ? "qp-pill qp-pill-warn"
                      : "qp-pill qp-pill-idle"
                }
              >
                {formatPqcRegistrationLabel(connection.pqcRegistered)}
              </span>
            </div>
          </div>
        </div>
      )}

      {isConnected && connection?.networkWarning && (
        <div
          role="status"
          className={`qp-alert ${connection.wrongNetwork ? "qp-alert-err" : "qp-alert-warn"}`}
        >
          {connection.networkWarning}
        </div>
      )}

      {error && (
        <div role="alert" className="qp-alert qp-alert-err">
          {error}
        </div>
      )}
    </section>
  );
}
