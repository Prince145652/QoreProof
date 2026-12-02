import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";

import { useWallet } from "../hooks/useWallet.js";
import {
  hashDocumentFile,
  MAX_DOCUMENT_BYTES,
  MAX_MEMO_UTF8_BYTES,
  type DocumentHashResult,
} from "../lib/documentHash.js";
import {
  anchorDocumentProof,
  buildProofAnchorPlan,
  checkPreBroadcastBalance,
  DEFAULT_PROOF_GAS_LIMIT,
  deriveRegisterPreflightState,
  deriveRegisterRecheckState,
  fetchAdvisoryAnchorFee,
  ProofRegistryError,
  toSafeUiErrorMessage,
  verifyProofByTxHash,
  type AdvisoryAnchorFeeResult,
  type AnchorProofResult,
  type PqcChainVerificationDetails,
  type PreBroadcastBalanceCheck,
  type RegisterRecheckOutcome,
} from "../lib/proofRegistry.js";
import { getQoreClient } from "../lib/qoreClient.js";
import { truncateAddress } from "../lib/qorexWallet.js";
import { copyTxShareLink } from "../lib/shareLink.js";

function formatPqcEvidence(status: "present" | "absent" | "unknown"): string {
  if (status === "present") {
    return "Present (/qorechain.pqc.v1.PQCHybridSignature in tx extension_options)";
  }
  if (status === "absent") {
    return "Absent (no PQCHybridSignature found in tx extension_options)";
  }
  return "Unknown (tx extension_options unavailable)";
}

function formatPqcChainVerification(details?: PqcChainVerificationDetails | null): string {
  if (!details) return "UNKNOWN (tx_response.events unavailable)";
  const labelMap: Record<PqcChainVerificationDetails["status"], string> = {
    verified: "VERIFIED",
    failed: "FAILED",
    wrong_issuer: "ISSUER MISMATCH",
    absent: "ABSENT",
    malformed: "MALFORMED",
    unknown: "UNKNOWN",
  };
  const policy = details.policyEvent
    ? [
        details.policyEvent.algorithmId,
        details.policyEvent.keyType,
        details.policyEvent.hybridMode,
        details.policyEvent.status,
      ]
        .filter(Boolean)
        .join(" / ")
    : null;
  const algPart = details.algorithmId ? ` · algorithm=${details.algorithmId}` : "";
  const policyPart = policy ? ` · pqc_verify=[${policy}]` : "";
  return `${labelMap[details.status]}${algPart}${policyPart}`;
}

export function RegisterProofCard({
  onProofRegistered,
  onBalanceUpdate,
}: {
  onProofRegistered?: (txHash: string) => void;
  onBalanceUpdate?: (state: {
    senderAddress: string | null;
    balanceCheck: PreBroadcastBalanceCheck | null;
    loading: boolean;
  }) => void;
}): JSX.Element {
  const client = useMemo(() => getQoreClient(), []);
  const { connection } = useWallet();

  const [docHash, setDocHash] = useState<DocumentHashResult | null>(null);
  const [includeFileName, setIncludeFileName] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [hashing, setHashing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);
  const [fallbackShareUrl, setFallbackShareUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const blobRevokeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (blobRevokeTimerRef.current !== null) {
        window.clearTimeout(blobRevokeTimerRef.current);
      }
    };
  }, []);
  const [result, setResult] = useState<AnchorProofResult | null>(null);
  const [recheckOutcome, setRecheckOutcome] = useState<RegisterRecheckOutcome | null>(
    null,
  );
  const [balanceCheck, setBalanceCheck] = useState<PreBroadcastBalanceCheck | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [balanceRefreshNonce, setBalanceRefreshNonce] = useState(0);
  const [advisoryFee, setAdvisoryFee] = useState<AdvisoryAnchorFeeResult | null>(null);
  const [feeLoading, setFeeLoading] = useState(false);
  const [feeRefreshNonce, setFeeRefreshNonce] = useState(0);

  const senderAddress =
    connection?.nativeAccountStatus === "connected"
      ? connection.qorAddress
      : null;

  const anchorPlan = useMemo(() => {
    if (!docHash || !senderAddress) return null;
    try {
      return buildProofAnchorPlan({
        senderAddress,
        sha256Hex: docHash.sha256Hex,
        fileSize: docHash.fileSize,
        timestampSec: docHash.computedAtSec,
        fileName: docHash.fileName,
        includeFileName,
      });
    } catch {
      return null;
    }
  }, [docHash, includeFileName, senderAddress]);

  const wrongEvmNetwork = connection?.evmNetworkStatus === "wrong_network";
  const missingCapability =
    connection !== null && !connection.signAndBroadcastSupported;

  useEffect(() => {
    if (!senderAddress) {
      setBalanceCheck(null);
      setBalanceLoading(false);
      return;
    }

    let cancelled = false;
    setBalanceCheck(null);
    setBalanceLoading(true);
    void checkPreBroadcastBalance({
      senderAddress,
      includeFeeEstimate: false,
      client,
    })
      .then((res) => {
        if (!cancelled) {
          setBalanceCheck(res);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBalanceCheck(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBalanceLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [senderAddress, balanceRefreshNonce, client]);

  useEffect(() => {
    onBalanceUpdate?.({
      senderAddress,
      balanceCheck,
      loading: balanceLoading,
    });
  }, [balanceCheck, balanceLoading, onBalanceUpdate, senderAddress]);

  useEffect(() => {
    if (!senderAddress) {
      setAdvisoryFee(null);
      setFeeLoading(false);
      return;
    }

    let cancelled = false;
    setAdvisoryFee(null);
    setFeeLoading(true);
    void fetchAdvisoryAnchorFee({
      gasLimit: anchorPlan?.gasLimit ?? DEFAULT_PROOF_GAS_LIMIT,
      client,
    })
      .then((res) => {
        if (!cancelled) {
          setAdvisoryFee(res);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAdvisoryFee(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setFeeLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [senderAddress, anchorPlan?.gasLimit, feeRefreshNonce, client]);

  const preflightUi = deriveRegisterPreflightState({
    hasPlan: Boolean(anchorPlan),
    activeSenderAddress: senderAddress,
    hasSender: Boolean(senderAddress),
    missingCapability,
    submitting,
    hashing,
    balanceLoading,
    balanceCheck,
    feeLoading,
    advisoryFee,
  });
  const canBroadcast = preflightUi.canBroadcast;

  async function processSelectedFile(file: File | undefined): Promise<void> {
    setError(null);
    setResult(null);
    setRecheckOutcome(null);
    if (!file) {
      setDocHash(null);
      return;
    }

    setHashing(true);
    try {
      const hashed = await hashDocumentFile(file);
      setDocHash(hashed);
    } catch (err) {
      setDocHash(null);
      setError(
        toSafeUiErrorMessage(
          err,
          "Unable to hash the selected document in this browser.",
        ),
      );
    } finally {
      setHashing(false);
    }
  }

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    await processSelectedFile(e.target.files?.[0]);
  }

  function handleDragOver(e: DragEvent<HTMLDivElement>): void {
    e.preventDefault();
    if (!hashing && !submitting) {
      setDragging(true);
    }
  }

  function handleDragLeave(e: DragEvent<HTMLDivElement>): void {
    e.preventDefault();
    setDragging(false);
  }

  function handleDrop(e: DragEvent<HTMLDivElement>): void {
    e.preventDefault();
    setDragging(false);
    if (hashing || submitting) return;
    void processSelectedFile(e.dataTransfer.files?.[0]);
  }

  async function handleRegister(): Promise<void> {
    if (!anchorPlan || !connection) return;
    setError(null);
    setResult(null);
    setRecheckOutcome(null);
    setSubmitting(true);
    try {
      const anchored = await anchorDocumentProof({
        connection,
        plan: anchorPlan,
        client,
      });
      setResult(anchored);
      if (anchored.verificationStatus === "VERIFIED") {
        onProofRegistered?.(anchored.txHash);
      }
    } catch (err) {
      setError(
        toSafeUiErrorMessage(err, "Failed to register proof on Diana Testnet."),
      );
      if (
        err instanceof ProofRegistryError &&
        (err.code === "INSUFFICIENT_BALANCE" ||
          err.code === "BALANCE_UNAVAILABLE" ||
          err.code === "NETWORK_UNAVAILABLE" ||
          err.code === "TIMEOUT" ||
          err.code === "HTTP_ERROR" ||
          err.code === "MALFORMED_RESPONSE")
      ) {
        setBalanceRefreshNonce((n) => n + 1);
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handleRefreshPreflight(): void {
    setBalanceRefreshNonce((n) => n + 1);
    setFeeRefreshNonce((n) => n + 1);
  }

  async function handleRecheck(): Promise<void> {
    if (!result || result.verificationStatus === "VERIFIED") return;
    setError(null);
    setRechecking(true);
    try {
      const checked = await verifyProofByTxHash({
        sha256Hex: result.plan.payload.h,
        txHash: result.txHash,
        client,
      });
      const outcome = deriveRegisterRecheckState(checked);
      setRecheckOutcome(outcome);
      if (outcome.displayStatus === "VERIFIED" && outcome.verifiedRecord) {
        setResult({
          ...result,
          verificationStatus: "VERIFIED",
          verifiedRecord: outcome.verifiedRecord,
        });
        onProofRegistered?.(result.txHash);
      }
    } catch (err) {
      setError(
        toSafeUiErrorMessage(
          err,
          "Unable to query transaction status on Diana Testnet.",
        ),
      );
    } finally {
      setRechecking(false);
    }
  }

  function handleDownloadReceipt(): void {
    if (!result) return;
    const receipt = {
      network: result.plan.chainId,
      verificationStatus: result.verificationStatus,
      txHash: result.txHash,
      sha256Hex: result.plan.payload.h,
      anchorAddress: result.plan.anchorAddress,
      issuerAddress: result.plan.senderAddress,
      amount: result.plan.amount,
      memo: result.plan.payload,
      shieldState: result.shieldState,
      pqcEvidenceStatus: result.verifiedRecord?.pqcEvidenceStatus ?? "unknown",
      pqcVerifyEvent: result.verifiedRecord?.pqcVerifyEvent ?? null,
      height: result.verifiedRecord?.height ?? null,
      timestamp: result.verifiedRecord?.timestamp ?? null,
    };
    const blob = new Blob([JSON.stringify(receipt, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `qoreproof-${result.plan.payload.h.slice(0, 12)}.json`;
    link.click();
    if (blobRevokeTimerRef.current !== null) {
      window.clearTimeout(blobRevokeTimerRef.current);
    }
    blobRevokeTimerRef.current = window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  return (
    <section aria-label="Register document proof" className="qp-card qp-card-accent">
      <div className="qp-card-header">
        <div>
          <h2 className="qp-card-title">Register Document Proof</h2>
          <p className="qp-card-desc">
            Your document is hashed locally in your browser using Web Crypto SHA-256.
            The original file never leaves your device.
          </p>
        </div>
        <span className="qp-pill qp-pill-orange">Client-Side SHA-256</span>
      </div>

      <div>
        <label htmlFor="register-proof-file" className="qp-label">
          Select or drop document (max {MAX_DOCUMENT_BYTES / (1024 * 1024)} MiB)
        </label>
        <div
          className={`qp-dropzone ${dragging ? "is-dragging" : ""}`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <input
            id="register-proof-file"
            type="file"
            className="qp-dropzone-input"
            onChange={(e) => void handleFileChange(e)}
            disabled={hashing || submitting}
          />
          <div className="qp-dropzone-title">
            {hashing
              ? "Computing SHA-256 digest locally…"
              : docHash
                ? `Selected: ${docHash.fileName} (${docHash.fileSize} bytes)`
                : "Drop a file here or click to browse"}
          </div>
          <div className="qp-dropzone-hint">
            Zero file upload &middot; Deterministic qor1 anchor address derived in memory
          </div>
        </div>
      </div>

      {docHash && (
        <div className="qp-subpanel">
          <div className="qp-subpanel-title">Local Fingerprint</div>
          <div className="qp-kv-grid">
            <div className="qp-kv-item">
              <div className="qp-kv-label">SHA-256 Hash</div>
              <div className="qp-kv-val">
                <code className="qp-code">{docHash.sha256Hex}</code>
              </div>
            </div>
            <div className="qp-kv-item">
              <div className="qp-kv-label">Deterministic Anchor Address</div>
              <div className="qp-kv-val">
                <code className="qp-code">{docHash.anchorAddress}</code>
              </div>
            </div>
            <div className="qp-kv-item">
              <div className="qp-kv-label">File Size &amp; Timestamp</div>
              <div className="qp-kv-val">
                {docHash.fileSize} bytes &middot; {docHash.computedAtSec} (
                {new Date(docHash.computedAtSec * 1000).toISOString()})
              </div>
            </div>
          </div>

          <label className="qp-checkbox-row">
            <input
              type="checkbox"
              checked={includeFileName}
              onChange={(e) => setIncludeFileName(e.target.checked)}
              disabled={submitting}
            />
            <span>
              Include filename in public on-chain memo (optional; excluded by default)
            </span>
          </label>
        </div>
      )}

      {docHash && !senderAddress && (
        <div className="qp-alert qp-alert-warn">
          Connect your QoreX native account to preview and register this proof on Diana
          Testnet.
        </div>
      )}

      {anchorPlan && (
        <div className="qp-subpanel">
          <div className="qp-subpanel-title">
            Transaction Preview (Before QoreX Approval)
          </div>

          <div className="qp-kv-grid">
            <div className="qp-kv-item">
              <div className="qp-kv-label">Target Chain</div>
              <div className="qp-kv-val">
                <code className="qp-code">{anchorPlan.chainId}</code>
              </div>
            </div>
            <div className="qp-kv-item">
              <div className="qp-kv-label">Sender</div>
              <div className="qp-kv-val">
                <code className="qp-code" title={anchorPlan.senderAddress}>
                  {truncateAddress(anchorPlan.senderAddress)}
                </code>
              </div>
            </div>
            <div className="qp-kv-item">
              <div className="qp-kv-label">Recipient (Hash-Derived Anchor)</div>
              <div className="qp-kv-val">
                <code className="qp-code">{anchorPlan.anchorAddress}</code>
              </div>
            </div>
            <div className="qp-kv-item">
              <div className="qp-kv-label">Transfer Amount</div>
              <div className="qp-kv-val">
                {anchorPlan.amount.amount} {anchorPlan.amount.denom} (0.000001 QOR)
              </div>
            </div>
            <div className="qp-kv-item">
              <div className="qp-kv-label">Native Balance (`uqor`)</div>
              <div className="qp-kv-val">
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                  <span>
                    {balanceLoading
                      ? "Checking…"
                      : balanceCheck?.balanceConfirmed &&
                          balanceCheck.senderAddress === senderAddress
                        ? `${balanceCheck.balanceUqor} uqor`
                        : "Unavailable (blocking broadcast)"}
                  </span>
                  <button
                    type="button"
                    onClick={handleRefreshPreflight}
                    disabled={balanceLoading || submitting}
                    className="qp-btn qp-btn-sm"
                  >
                    {balanceLoading ? "Refreshing…" : "Refresh balance"}
                  </button>
                </div>
              </div>
            </div>
            <div className="qp-kv-item">
              <div className="qp-kv-label">Advisory Fee Estimate</div>
              <div className="qp-kv-val">
                {preflightUi.feeDisplayText} (gas hint: {anchorPlan.gasLimit})
              </div>
            </div>
          </div>

          {preflightUi.balanceBannerMessage &&
            (preflightUi.balanceTone === "error" ||
              preflightUi.balanceTone === "insufficient") && (
              <div role="alert" className="qp-alert qp-alert-err">
                <div>{preflightUi.balanceBannerMessage}</div>
                {preflightUi.showRetryBalance && (
                  <button
                    type="button"
                    onClick={handleRefreshPreflight}
                    disabled={balanceLoading || submitting}
                    className="qp-btn qp-btn-sm"
                    style={{ marginTop: "0.5rem" }}
                  >
                    Retry balance check
                  </button>
                )}
              </div>
            )}

          <div style={{ marginTop: "0.85rem" }}>
            <div className="qp-kv-label">
              Public On-Chain Memo ({anchorPlan.memoByteLength}/{MAX_MEMO_UTF8_BYTES} UTF-8 bytes)
            </div>
            <div style={{ color: "var(--status-warn-fg)", fontSize: "0.78rem", marginBottom: "0.3rem" }}>
              Disclosure: All memo contents are permanently public on QoreChain Diana Testnet.
              {anchorPlan.fileNameTruncated
                ? " Filename was truncated to fit the 256-byte limit."
                : ""}
            </div>
            <pre className="qp-pre">{anchorPlan.memo}</pre>
          </div>

          {connection?.pqcRegistered === false && (
            <div className="qp-alert qp-alert-warn">
              Note: On-chain PQC key status is currently Not registered. Diana Testnet
              may reject transactions unless your account has a registered ML-DSA-87 key.
            </div>
          )}

          {wrongEvmNetwork && (
            <div className="qp-alert qp-alert-warn">
              Note: QoreX EVM reported a different network ({connection?.evmChainId ?? "unknown"}).
              Native Diana Testnet proof registration remains available via the QoreChain
              native lane.
            </div>
          )}

          {missingCapability && (
            <div className="qp-alert qp-alert-err">
              Blocked: Installed QoreX wallet does not declare signAndBroadcast
              capability.
            </div>
          )}

          <div style={{ marginTop: "0.95rem" }}>
            <button
              type="button"
              onClick={() => void handleRegister()}
              disabled={!canBroadcast}
              className="qp-btn qp-btn-primary"
            >
              {submitting
                ? "Waiting for QoreX & Diana Testnet…"
                : "Register Proof on Diana Testnet"}
            </button>
          </div>
        </div>
      )}

      {result &&
        (() => {
          const isVerified = result.verificationStatus === "VERIFIED";
          const resultTone = isVerified
            ? "success"
            : (recheckOutcome?.tone ?? "warning");
          const resultLabel = isVerified
            ? "VERIFIED ON-CHAIN"
            : (recheckOutcome?.label ??
                "PENDING CONFIRMATION (not yet verified on-chain)");
          const resultReason = isVerified ? null : (recheckOutcome?.reason ?? null);
          const allowRecheck = isVerified
            ? false
            : (recheckOutcome?.allowRecheck ?? true);
          const alertClass =
            resultTone === "success"
              ? "qp-alert qp-alert-ok"
              : resultTone === "error"
                ? "qp-alert qp-alert-err"
                : "qp-alert qp-alert-warn";

          return (
            <div role="status" className={alertClass}>
              <div className="qp-alert-title">{resultLabel}</div>
              {resultReason && <p className="qp-alert-body">{resultReason}</p>}
              <div className="qp-alert-body" style={{ display: "grid", gap: "0.3rem" }}>
                <div>
                  <strong>Tx Hash:</strong>{" "}
                  <code className="qp-code">{result.txHash}</code>
                </div>
                {result.verifiedRecord && (
                  <div>
                    <strong>Block Height:</strong> {result.verifiedRecord.height}{" "}
                    &middot; <strong>Timestamp:</strong>{" "}
                    {result.verifiedRecord.timestamp ?? "n/a"}
                  </div>
                )}
                <div>
                  <strong>QoreX Shield Status:</strong> {result.shieldState}
                </div>
                <div>
                  <strong>Tx PQC Extension (extension_options):</strong>{" "}
                  {formatPqcEvidence(
                    result.verifiedRecord?.pqcEvidenceStatus ?? "unknown",
                  )}
                </div>
                <div>
                  <strong>Chain PQC Verification (pqc_hybrid_verify):</strong>{" "}
                  {formatPqcChainVerification(
                    result.verifiedRecord?.pqcVerifyEvent ?? null,
                  )}
                </div>
              </div>

              <div className="qp-btn-row" style={{ marginTop: "0.75rem" }}>
                {allowRecheck && (
                  <button
                    type="button"
                    onClick={() => void handleRecheck()}
                    disabled={rechecking}
                    className="qp-btn qp-btn-sm"
                  >
                    {rechecking ? "Checking…" : "Re-check on-chain inclusion"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleDownloadReceipt}
                  className="qp-btn qp-btn-sm"
                >
                  Download Proof Receipt (.json)
                </button>
                {isVerified && (
                  <button
                    type="button"
                    onClick={() => {
                      const targetHash = result.verifiedRecord?.txHash ?? result.txHash;
                      setFallbackShareUrl(null);
                      void copyTxShareLink(targetHash)
                        .then(({ url, copied }) => {
                          if (copied) {
                            setCopiedShare(true);
                            if (copyTimerRef.current !== null) {
                              window.clearTimeout(copyTimerRef.current);
                            }
                            copyTimerRef.current = window.setTimeout(() => {
                              setCopiedShare(false);
                            }, 2000);
                          } else {
                            setCopiedShare(false);
                            setFallbackShareUrl(url);
                          }
                        })
                        .catch((err) => {
                          setError(
                            toSafeUiErrorMessage(
                              err,
                              "Unable to build shareable link for this transaction.",
                            ),
                          );
                        });
                    }}
                    className="qp-btn qp-btn-sm"
                  >
                    {copiedShare ? "Copied Share Link!" : "Copy Share Link"}
                  </button>
                )}
              </div>
              {fallbackShareUrl && (
                <div style={{ marginTop: "0.65rem" }}>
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
            </div>
          );
        })()}

      {error && (
        <div role="alert" className="qp-alert qp-alert-err">
          {error}
        </div>
      )}
    </section>
  );
}
