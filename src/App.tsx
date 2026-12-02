import { useCallback, useMemo, useState } from "react";

import { ProofHistoryList } from "./components/ProofHistoryList.js";
import { RegisterProofCard } from "./components/RegisterProofCard.js";
import { VerifyProofCard } from "./components/VerifyProofCard.js";
import { WalletBar } from "./components/WalletBar.js";
import { WalletProvider } from "./context/WalletContext.js";
import { useWallet } from "./hooks/useWallet.js";
import {
  parseTxQueryParam,
  type IssuerProofsResult,
  type PreBroadcastBalanceCheck,
} from "./lib/proofRegistry.js";
import { getQoreClient, REST_URL } from "./lib/qoreClient.js";
import { truncateAddress } from "./lib/qorexWallet.js";

interface Balance {
  denom: string;
  amount: string;
}

type NavSection = "dashboard" | "register" | "verify" | "history" | "wallet";

const SECTION_META: Record<
  NavSection,
  { label: string; subtitle: string }
> = {
  dashboard: {
    label: "Dashboard Overview",
    subtitle: "Real-time Diana Testnet, QoreX PQC & notarization status",
  },
  register: {
    label: "Register Proof",
    subtitle: "Local SHA-256 hashing & transparent on-chain anchoring",
  },
  verify: {
    label: "Verify Proof",
    subtitle: "Independent read-only document & tx verification",
  },
  history: {
    label: "Proof History",
    subtitle: "Paginated issuer proof ledger & PQC extension inspection",
  },
  wallet: {
    label: "Wallet & Diagnostics",
    subtitle: "QoreX native/EVM sessions & chain read utilities",
  },
};

function BrandShieldIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M12 2.5L4.5 5.8V11.6C4.5 16.55 7.7 21.05 12 22.5C16.3 21.05 19.5 16.55 19.5 11.6V5.8L12 2.5Z"
        stroke="#fb923c"
        strokeWidth="1.8"
        fill="rgba(249, 115, 22, 0.16)"
      />
      <path
        d="M9.2 12.2L11.2 14.2L15.2 9.8"
        stroke="#fbbf24"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function NavIcon({ section }: { section: NavSection }): JSX.Element {
  if (section === "dashboard") {
    return (
      <svg className="qp-nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3" y="3" width="8" height="8" rx="2" stroke="currentColor" strokeWidth="1.7" />
        <rect x="13" y="3" width="8" height="5" rx="2" stroke="currentColor" strokeWidth="1.7" />
        <rect x="13" y="10" width="8" height="11" rx="2" stroke="currentColor" strokeWidth="1.7" />
        <rect x="3" y="13" width="8" height="8" rx="2" stroke="currentColor" strokeWidth="1.7" />
      </svg>
    );
  }
  if (section === "register") {
    return (
      <svg className="qp-nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"
          stroke="currentColor"
          strokeWidth="1.7"
        />
        <path d="M12 11v6M9 14h6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
    );
  }
  if (section === "verify") {
    return (
      <svg className="qp-nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="1.7" />
        <path d="M16.5 16.5L21 21" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        <path d="M8.5 11.2L10.3 13L13.8 9.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (section === "history") {
    return (
      <svg className="qp-nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M4 6h16M4 12h16M4 18h10" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="qp-nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="6" width="18" height="13" rx="2.5" stroke="currentColor" strokeWidth="1.7" />
      <path d="M15 12.5h6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

function Dashboard(): JSX.Element {
  // One client for the app's lifetime (pinned to Diana Testnet).
  const client = useMemo(() => getQoreClient(), []);
  const { status, connection, connect } = useWallet();

  const initialTxQuery = useMemo(
    () =>
      parseTxQueryParam(
        typeof window !== "undefined" ? window.location.search : "",
      ),
    [],
  );

  const [activeSection, setActiveSection] = useState<NavSection>(() =>
    initialTxQuery.present ? "verify" : "dashboard",
  );
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [address, setAddress] = useState("");
  const [balances, setBalances] = useState<Balance[] | null>(null);
  const [tokenomics, setTokenomics] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [selectedTxHash, setSelectedTxHash] = useState<string | undefined>(
    () => initialTxQuery.txHash ?? undefined,
  );
  const [historyRefreshTrigger, setHistoryRefreshTrigger] = useState(0);
  const [historyResult, setHistoryResult] = useState<IssuerProofsResult | null>(
    null,
  );
  const [balanceState, setBalanceState] = useState<{
    senderAddress: string | null;
    balanceCheck: PreBroadcastBalanceCheck | null;
    loading: boolean;
  }>({
    senderAddress: null,
    balanceCheck: null,
    loading: false,
  });

  const isConnected = status === "connected" && connection !== null;
  const isConnecting = status === "connecting";
  const activeNativeAddress =
    connection?.nativeAccountStatus === "connected" ? connection.qorAddress : null;

  const navigateTo = useCallback((section: NavSection): void => {
    setActiveSection(section);
    setMobileNavOpen(false);
  }, []);

  const handleBalanceUpdate = useCallback(
    (next: {
      senderAddress: string | null;
      balanceCheck: PreBroadcastBalanceCheck | null;
      loading: boolean;
    }): void => {
      setBalanceState(next);
    },
    [],
  );

  const handleProofRegistered = useCallback((txHash: string): void => {
    setSelectedTxHash(txHash);
    setHistoryRefreshTrigger((n) => n + 1);
  }, []);

  const handleSelectTxHash = useCallback((txHash: string): void => {
    setSelectedTxHash(txHash);
    setActiveSection("verify");
    setMobileNavOpen(false);
  }, []);

  async function loadBalance(): Promise<void> {
    setError(null);
    setBalances(null);
    if (!address.trim()) {
      setError("Enter an address first.");
      return;
    }
    setLoading(true);
    try {
      const res = await client.rest.getAllBalances(address.trim());
      setBalances(res.balances as Balance[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function loadTokenomics(): Promise<void> {
    setError(null);
    setTokenomics(null);
    setLoading(true);
    try {
      const overview = await client.qor.getTokenomicsOverview();
      setTokenomics(JSON.stringify(overview, null, 2));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  const confirmedBalanceMatch =
    activeNativeAddress !== null &&
    balanceState.senderAddress === activeNativeAddress &&
    balanceState.balanceCheck?.balanceConfirmed &&
    balanceState.balanceCheck.senderAddress === activeNativeAddress;

  const navItems: Array<{ id: NavSection; label: string }> = [
    { id: "dashboard", label: "Dashboard" },
    { id: "register", label: "Register Proof" },
    { id: "verify", label: "Verify Proof" },
    { id: "history", label: "Proof History" },
    { id: "wallet", label: "Wallet" },
  ];

  const meta = SECTION_META[activeSection];

  return (
    <div className="qp-shell">
      <div
        className={`qp-drawer-backdrop ${mobileNavOpen ? "is-open" : ""}`}
        onClick={() => setMobileNavOpen(false)}
        aria-hidden="true"
      />

      <aside
        id="qp-sidebar-nav"
        aria-label="Primary navigation"
        className={`qp-sidebar ${mobileNavOpen ? "is-open" : ""}`}
      >
        <div>
          <div className="qp-brand">
            <div className="qp-brand-icon">
              <BrandShieldIcon />
            </div>
            <div className="qp-brand-text">
              <div className="qp-brand-title">QoreProof</div>
              <div className="qp-brand-sub">Diana Testnet Notary</div>
            </div>
          </div>

          <nav className="qp-nav">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateTo(item.id)}
                aria-current={activeSection === item.id ? "page" : undefined}
                className={`qp-nav-item ${activeSection === item.id ? "is-active" : ""}`}
              >
                <NavIcon section={item.id} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </div>

        <div className="qp-sidebar-footer">
          <div className="qp-sidebar-footer-title">Zero-Upload Privacy</div>
          <div>
            SHA-256 hashing stays in browser memory. Anchoring runs strictly on{" "}
            <code className="qp-code">{client.network.chainId ?? "qorechain-diana"}</code>.
          </div>
        </div>
      </aside>

      <div className="qp-workspace">
        <header className="qp-topbar">
          <div className="qp-topbar-left">
            <button
              type="button"
              className="qp-mobile-menu-btn"
              onClick={() => setMobileNavOpen((open) => !open)}
              aria-expanded={mobileNavOpen}
              aria-controls="qp-sidebar-nav"
              aria-label="Toggle navigation menu"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M4 7h16M4 12h16M4 17h16"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                />
              </svg>
            </button>
            <div>
              <h1 className="qp-page-heading">
                QoreProof &middot; {meta.label}
              </h1>
              <div className="qp-page-subtitle">{meta.subtitle}</div>
            </div>
          </div>

          <div className="qp-topbar-badges">
            <span className="qp-pill qp-pill-orange">
              Diana Testnet ({client.network.chainId ?? "qorechain-diana"})
            </span>
            <span
              className={
                isConnected
                  ? "qp-pill qp-pill-ok"
                  : isConnecting
                    ? "qp-pill qp-pill-warn"
                    : "qp-pill qp-pill-idle"
              }
            >
              QoreX:{" "}
              {isConnected
                ? "Connected"
                : isConnecting
                  ? "Connecting…"
                  : "Disconnected"}
            </span>
            <span
              className={
                activeNativeAddress
                  ? "qp-pill qp-pill-ok"
                  : connection?.nativeAccountStatus === "unverified"
                    ? "qp-pill qp-pill-warn"
                    : "qp-pill qp-pill-idle"
              }
              title={activeNativeAddress ?? undefined}
            >
              Native:{" "}
              {activeNativeAddress
                ? truncateAddress(activeNativeAddress, 8, 5)
                : connection?.nativeAccountStatus === "unverified"
                  ? "Unverified"
                  : "Unavailable"}
            </span>
          </div>
        </header>

        <main className="qp-main">
          {/* DASHBOARD OVERVIEW */}
          <div className={activeSection === "dashboard" ? "" : "qp-section-hidden"}>
            <section aria-label="Dashboard overview">
              <div className="qp-card qp-card-accent" style={{ marginBottom: "1rem" }}>
                <div className="qp-card-header" style={{ marginBottom: 0 }}>
                  <div>
                    <h2 className="qp-card-title">Security &amp; Network Overview</h2>
                    <p className="qp-card-desc">
                      Live QoreChain Diana Testnet telemetry derived directly from SDK &amp; QoreX provider state.
                    </p>
                  </div>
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
                    <button
                      type="button"
                      onClick={() => navigateTo("wallet")}
                      className="qp-btn"
                    >
                      Manage Wallet
                    </button>
                  )}
                </div>
              </div>

              <div className="qp-metrics-grid">
                <div className="qp-metric-card">
                  <div className="qp-metric-label">Network Status</div>
                  <div className="qp-metric-value">
                    {client.network.chainId ?? "qorechain-diana"}
                  </div>
                  <div className="qp-metric-meta">
                    Preset: {client.network.name} &middot; REST: <code>{REST_URL}</code>
                  </div>
                </div>

                <div className="qp-metric-card">
                  <div className="qp-metric-label">Native Wallet Connection</div>
                  <div className="qp-metric-value">
                    {!isConnected
                      ? "Disconnected"
                      : activeNativeAddress
                        ? truncateAddress(activeNativeAddress)
                        : connection.nativeAccountStatus}
                  </div>
                  <div className="qp-metric-meta">
                    {!isConnected
                      ? "Connect QoreX to enable anchoring"
                      : `Status: ${connection.nativeAccountStatus} (${connection.nativeChainRequested ?? "none"})`}
                  </div>
                </div>

                <div className="qp-metric-card">
                  <div className="qp-metric-label">Native Balance (`uqor`)</div>
                  <div className="qp-metric-value">
                    {!activeNativeAddress
                      ? "Wallet not connected"
                      : balanceState.loading
                        ? "Checking…"
                        : confirmedBalanceMatch
                          ? `${balanceState.balanceCheck?.balanceUqor} uqor`
                          : "Unavailable"}
                  </div>
                  <div className="qp-metric-meta">
                    {!activeNativeAddress
                      ? "Minimum 1 uqor required per anchor"
                      : confirmedBalanceMatch
                        ? balanceState.balanceCheck?.sufficient
                          ? "Confirmed >= 1 uqor anchor threshold"
                          : "Below 1 uqor minimum"
                        : "Blocking broadcast until confirmed"}
                  </div>
                </div>

                <div className="qp-metric-card">
                  <div className="qp-metric-label">PQC Capability</div>
                  <div className="qp-metric-value">
                    {!isConnected
                      ? "Disconnected"
                      : connection.signAndBroadcastSupported
                        ? "signAndBroadcast Ready"
                        : "Unsupported"}
                  </div>
                  <div className="qp-metric-meta">
                    Post-quantum proof relies on on-chain extension evidence
                  </div>
                </div>

                <div className="qp-metric-card">
                  <div className="qp-metric-label">On-Chain PQC Key Status</div>
                  <div className="qp-metric-value">
                    {!isConnected
                      ? "Disconnected"
                      : connection.pqcRegistered === true
                        ? "Registered on-chain"
                        : connection.pqcRegistered === false
                          ? "Not registered on-chain"
                          : "Unknown (unavailable)"}
                  </div>
                  <div className="qp-metric-meta">
                    ML-DSA-87 account registry check
                  </div>
                </div>

                <div className="qp-metric-card">
                  <div className="qp-metric-label">Anchored Proof Count</div>
                  <div className="qp-metric-value">
                    {historyResult !== null
                      ? `${historyResult.records.length}${historyResult.paginationComplete ? "" : "+"}`
                      : "Not loaded"}
                  </div>
                  <div className="qp-metric-meta">
                    {historyResult !== null
                      ? historyResult.paginationComplete
                        ? "Verified proofs from loaded history"
                        : "Pagination incomplete (more pages exist)"
                      : "Load proofs in Proof History to query chain"}
                  </div>
                </div>
              </div>

              <div className="qp-quick-grid">
                <div className="qp-quick-card">
                  <div>
                    <h3>Notarize Document</h3>
                    <p>
                      Hash any file locally via SHA-256 and anchor its 256-byte v1 proof memo on Diana Testnet.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigateTo("register")}
                    className="qp-btn qp-btn-primary"
                  >
                    Open Register Proof
                  </button>
                </div>

                <div className="qp-quick-card">
                  <div>
                    <h3>Verify Authenticity</h3>
                    <p>
                      Re-hash a document against a transaction hash or anchor address—no wallet needed.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigateTo("verify")}
                    className="qp-btn"
                  >
                    Open Verify Proof
                  </button>
                </div>

                <div className="qp-quick-card">
                  <div>
                    <h3>Audit History</h3>
                    <p>
                      Inspect paginated anchor transactions, block heights, and on-chain PQC extension evidence.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigateTo("history")}
                    className="qp-btn"
                  >
                    Open Proof History
                  </button>
                </div>
              </div>
            </section>
          </div>

          {/* REGISTER PROOF (kept mounted so hashed doc / results persist) */}
          <div className={activeSection === "register" ? "" : "qp-section-hidden"}>
            <RegisterProofCard
              onProofRegistered={handleProofRegistered}
              onBalanceUpdate={handleBalanceUpdate}
            />
          </div>

          {/* VERIFY PROOF (kept mounted so verification state persists) */}
          <div className={activeSection === "verify" ? "" : "qp-section-hidden"}>
            <VerifyProofCard
              selectedTxHash={selectedTxHash}
              initialUrlTxHash={initialTxQuery.txHash}
              initialUrlTxError={
                initialTxQuery.invalid
                  ? "Invalid transaction hash in URL query parameter (?tx=). Expected a 64-character hexadecimal transaction hash."
                  : null
              }
            />
          </div>

          {/* PROOF HISTORY (kept mounted so loaded ledger persists) */}
          <div className={activeSection === "history" ? "" : "qp-section-hidden"}>
            <ProofHistoryList
              refreshTrigger={historyRefreshTrigger}
              onSelectTxHash={handleSelectTxHash}
              onHistoryLoaded={setHistoryResult}
            />
          </div>

          {/* WALLET & CHAIN DIAGNOSTICS (kept mounted) */}
          <div className={activeSection === "wallet" ? "" : "qp-section-hidden"}>
            <WalletBar />

            <section aria-label="Native balance lookup" className="qp-card">
              <div className="qp-card-header">
                <div>
                  <h2 className="qp-card-title">Manual Address Balance</h2>
                  <p className="qp-card-desc">
                    Read all Cosmos bank balances for any QoreChain <code className="qp-code">qor1…</code> address.
                  </p>
                </div>
              </div>

              <div className="qp-input-row">
                <input
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="qor1…"
                  aria-label="QoreChain address"
                  className="qp-input"
                />
                {connection?.qorAddress && (
                  <button
                    type="button"
                    onClick={() => setAddress(connection.qorAddress ?? "")}
                    disabled={loading}
                    className="qp-btn"
                  >
                    Use connected qor1
                  </button>
                )}
                <button
                  type="button"
                  onClick={loadBalance}
                  disabled={loading}
                  className="qp-btn qp-btn-primary"
                >
                  Get balance
                </button>
              </div>

              {balances && (
                <div className="qp-subpanel">
                  {balances.length === 0 ? (
                    <span style={{ color: "var(--text-secondary)" }}>(no balances)</span>
                  ) : (
                    <ul style={{ margin: 0, paddingLeft: "1.15rem" }}>
                      {balances.map((b) => (
                        <li key={b.denom}>
                          {b.amount} {b.denom}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>

            <section aria-label="Tokenomics overview" className="qp-card">
              <div className="qp-card-header">
                <div>
                  <h2 className="qp-card-title">Tokenomics Overview</h2>
                  <p className="qp-card-desc">
                    Query <code className="qp-code">qor_getTokenomicsOverview</code> via EVM JSON-RPC when supported by endpoint.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadTokenomics}
                  disabled={loading}
                  className="qp-btn"
                >
                  Read qor_getTokenomicsOverview
                </button>
              </div>

              {tokenomics && <pre className="qp-pre">{tokenomics}</pre>}

              {error && (
                <div role="alert" className="qp-alert qp-alert-err">
                  {error}
                </div>
              )}
            </section>
          </div>
        </main>
      </div>
    </div>
  );
}

export function App(): JSX.Element {
  return (
    <WalletProvider>
      <Dashboard />
    </WalletProvider>
  );
}
