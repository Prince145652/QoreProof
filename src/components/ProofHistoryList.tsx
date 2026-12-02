import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useWallet } from "../hooks/useWallet.js";
import {
  fetchProofsByIssuerPaginated,
  ProofRegistryError,
  type IssuerProofsResult,
  type OnChainProofRecord,
} from "../lib/proofRegistry.js";
import { getQoreClient } from "../lib/qoreClient.js";
import { truncateAddress } from "../lib/qorexWallet.js";
import { copyTxShareLink } from "../lib/shareLink.js";

function pqcPillClass(status: OnChainProofRecord["pqcEvidenceStatus"]): string {
  if (status === "present") return "qp-pill qp-pill-ok";
  if (status === "absent") return "qp-pill qp-pill-warn";
  return "qp-pill qp-pill-idle";
}

function pqcVerifyPill(
  status: OnChainProofRecord["pqcVerifyEvent"]["status"],
): { pillClass: string; label: string } {
  if (status === "verified") return { pillClass: "qp-pill qp-pill-ok", label: "VERIFIED" };
  if (status === "failed") return { pillClass: "qp-pill qp-pill-err", label: "FAILED" };
  if (status === "wrong_issuer") return { pillClass: "qp-pill qp-pill-err", label: "ISSUER MISMATCH" };
  if (status === "malformed") return { pillClass: "qp-pill qp-pill-err", label: "MALFORMED" };
  if (status === "absent") return { pillClass: "qp-pill qp-pill-warn", label: "ABSENT" };
  return { pillClass: "qp-pill qp-pill-idle", label: "UNKNOWN" };
}

export function ProofHistoryList({
  refreshTrigger,
  onSelectTxHash,
  onHistoryLoaded,
}: {
  refreshTrigger?: number;
  onSelectTxHash?: (txHash: string) => void;
  onHistoryLoaded?: (result: IssuerProofsResult | null) => void;
}): JSX.Element {
  const client = useMemo(() => getQoreClient(), []);
  const { connection } = useWallet();
  const [issuerInput, setIssuerInput] = useState("");
  const [records, setRecords] = useState<OnChainProofRecord[] | null>(null);
  const [paginationComplete, setPaginationComplete] = useState<boolean>(true);
  const [totalAvailable, setTotalAvailable] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [copiedTxHash, setCopiedTxHash] = useState<string | null>(null);
  const [fallbackShareUrl, setFallbackShareUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const connectedAddress =
    connection?.nativeAccountStatus === "connected"
      ? connection.qorAddress
      : null;

  useEffect(() => {
    if (connectedAddress && !issuerInput) {
      setIssuerInput(connectedAddress);
    }
  }, [connectedAddress, issuerInput]);

  const loadHistory = useCallback(
    async (targetAddr: string): Promise<void> => {
      if (!targetAddr.trim()) return;
      setError(null);
      setLoading(true);
      try {
        const res = await fetchProofsByIssuerPaginated({
          issuerAddress: targetAddr.trim(),
          client,
        });
        setRecords(res.records);
        setPaginationComplete(res.paginationComplete);
        setTotalAvailable(res.totalAvailable);
        onHistoryLoaded?.(res);
      } catch (err) {
        setRecords(null);
        setPaginationComplete(true);
        setTotalAvailable(null);
        onHistoryLoaded?.(null);
        if (err instanceof ProofRegistryError) {
          setError(err.message);
        } else {
          setError("Unable to load issuer proof history from Diana Testnet.");
        }
      } finally {
        setLoading(false);
      }
    },
    [client, onHistoryLoaded],
  );

  useEffect(() => {
    if (connectedAddress && refreshTrigger) {
      void loadHistory(connectedAddress);
    }
  }, [connectedAddress, loadHistory, refreshTrigger]);

  return (
    <section aria-label="Issuer proof history" className="qp-card">
      <div className="qp-card-header">
        <div>
          <h2 className="qp-card-title">On-Chain Proof History</h2>
          <p className="qp-card-desc">
            Paginated, deduplicated QoreProof anchor transactions indexed by{" "}
            <code className="qp-code">message.sender</code> on Diana Testnet.
          </p>
        </div>
        {records && (
          <span className="qp-pill qp-pill-orange">
            {records.length}
            {!paginationComplete ? "+" : ""} verified proof
            {records.length === 1 && paginationComplete ? "" : "s"}
          </span>
        )}
      </div>

      <div className="qp-input-row">
        <input
          value={issuerInput}
          onChange={(e) => setIssuerInput(e.target.value)}
          placeholder="qor1… issuer address"
          aria-label="Issuer QoreChain address"
          className="qp-input"
        />
        {connectedAddress && connectedAddress !== issuerInput.trim() && (
          <button
            type="button"
            onClick={() => setIssuerInput(connectedAddress)}
            disabled={loading}
            className="qp-btn"
          >
            Use connected
          </button>
        )}
        <button
          type="button"
          onClick={() => void loadHistory(issuerInput)}
          disabled={loading || !issuerInput.trim()}
          className="qp-btn qp-btn-primary"
        >
          {loading ? "Loading…" : "Load Proofs"}
        </button>
      </div>

      {records && (
        <div style={{ marginTop: "0.95rem" }}>
          {!paginationComplete && (
            <div role="status" className="qp-alert qp-alert-warn">
              Pagination did not complete across all Diana Testnet transactions
              {totalAvailable !== null ? ` (reported total: ${totalAvailable})` : ""}.
              Older or additional proofs may not be shown.
            </div>
          )}

          {records.length === 0 ? (
            <div className="qp-subpanel" style={{ color: "var(--text-secondary)" }}>
              {paginationComplete
                ? "No QoreProof anchor transactions found for this address."
                : "No QoreProof anchor transactions were found in the scanned pages, and pagination was incomplete."}
            </div>
          ) : (
            <div className="qp-table-wrap">
              <table className="qp-table">
                <thead>
                  <tr>
                    <th>Tx Hash</th>
                    <th>Block Height</th>
                    <th>Verification Status</th>
                    <th>PQC Extension</th>
                    <th>PQC Chain Verify</th>
                    <th>Document SHA-256</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {records.map((rec) => (
                    <tr key={rec.txHash}>
                      <td>
                        <code className="qp-code" title={rec.txHash}>
                          {truncateAddress(rec.txHash, 10, 8)}
                        </code>
                      </td>
                      <td>{rec.height}</td>
                      <td>
                        <span className="qp-pill qp-pill-ok">Verified</span>
                      </td>
                      <td>
                        <span className={pqcPillClass(rec.pqcEvidenceStatus)}>
                          {rec.pqcEvidenceStatus}
                        </span>
                      </td>
                      <td>
                        {(() => {
                          const v = pqcVerifyPill(rec.pqcVerifyEvent.status);
                          const p = rec.pqcVerifyEvent.policyEvent;
                          const alg = rec.pqcVerifyEvent.algorithmId ?? p?.algorithmId;
                          const policyBits = [alg, p?.keyType, p?.hybridMode]
                            .filter(Boolean)
                            .join(" · ");
                          return (
                            <div style={{ display: "grid", gap: "0.2rem" }}>
                              <span className={v.pillClass}>{v.label}</span>
                              {policyBits && (
                                <span className="qp-muted" style={{ fontSize: "0.75rem" }}>
                                  {policyBits}
                                </span>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                      <td>
                        <div>
                          <code className="qp-code" title={rec.memo.h}>
                            {truncateAddress(rec.memo.h, 12, 8)}
                          </code>
                        </div>
                        <div style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                          {rec.memo.s} bytes{rec.memo.n ? ` · ${rec.memo.n}` : ""}
                        </div>
                      </td>
                      <td>
                        <div className="qp-btn-row">
                          {onSelectTxHash && (
                            <button
                              type="button"
                              onClick={() => onSelectTxHash(rec.txHash)}
                              className="qp-btn qp-btn-sm"
                            >
                              Use in Verifier
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setFallbackShareUrl(null);
                              void copyTxShareLink(rec.txHash)
                                .then(({ url, copied }) => {
                                  if (copied) {
                                    setCopiedTxHash(rec.txHash);
                                    if (copyTimerRef.current !== null) {
                                      window.clearTimeout(copyTimerRef.current);
                                    }
                                    copyTimerRef.current = window.setTimeout(() => {
                                      setCopiedTxHash((prev) =>
                                        prev === rec.txHash ? null : prev,
                                      );
                                    }, 2000);
                                  } else {
                                    setCopiedTxHash(null);
                                    setFallbackShareUrl(url);
                                  }
                                })
                                .catch(() => {
                                  setError(
                                    "Unable to build shareable link for this transaction.",
                                  );
                                });
                            }}
                            className="qp-btn qp-btn-sm"
                          >
                            {copiedTxHash === rec.txHash ? "Copied!" : "Copy Share Link"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {fallbackShareUrl && (
        <div role="status" className="qp-subpanel">
          <div className="qp-label">Copy Share Link manually:</div>
          <input
            type="text"
            readOnly
            value={fallbackShareUrl}
            aria-label="Shareable proof URL"
            className="qp-input"
            onFocus={(e) => e.currentTarget.select()}
          />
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
