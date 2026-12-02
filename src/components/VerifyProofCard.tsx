import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";

import {
  hashDocumentFile,
  MAX_DOCUMENT_BYTES,
  runLocalTamperSimulation,
  type DocumentHashResult,
  type LocalTamperSimulationResult,
} from "../lib/documentHash.js";
import {
  DIANA_SAMPLE_PROOF_TX_HASH,
  DUMMY_SAMPLE_DOCUMENT_PATH,
  inspectProofTxByHash,
  normalizeTxHash,
  toSafeUiErrorMessage,
  verifyProofByDocument,
  verifyProofByTxHash,
  type InspectProofTxResult,
  type OnChainProofRecord,
  type PqcChainVerificationDetails,
  type VerifyProofResult,
} from "../lib/proofRegistry.js";
import { getQoreClient } from "../lib/qoreClient.js";
import { truncateAddress } from "../lib/qorexWallet.js";
import { copyTxShareLink } from "../lib/shareLink.js";

function formatPqcEvidence(status: "present" | "absent" | "unknown"): string {
  if (status === "present") {
    return "Present (/qorechain.pqc.v1.PQCHybridSignature)";
  }
  if (status === "absent") {
    return "Absent (no PQCHybridSignature in tx extension_options)";
  }
  return "Unknown";
}

function pqcVerifyMeta(details: PqcChainVerificationDetails): {
  pillClass: string;
  label: string;
  summary: string;
} {
  if (details.status === "verified") {
    return {
      pillClass: "qp-pill qp-pill-ok",
      label: "VERIFIED",
      summary: `pqc_hybrid_verify status=verified${details.algorithmId ? ` (${details.algorithmId})` : ""}`,
    };
  }
  if (details.status === "failed") {
    return {
      pillClass: "qp-pill qp-pill-err",
      label: "FAILED",
      summary: `pqc_hybrid_verify status=${details.rawStatus ?? "non-verified"}`,
    };
  }
  if (details.status === "wrong_issuer") {
    return {
      pillClass: "qp-pill qp-pill-err",
      label: "ISSUER MISMATCH",
      summary: `Event address (${details.issuerAddress ? truncateAddress(details.issuerAddress) : "none"}) does not match tx issuer`,
    };
  }
  if (details.status === "malformed") {
    return {
      pillClass: "qp-pill qp-pill-err",
      label: "MALFORMED",
      summary: "pqc_hybrid_verify event payload is malformed or missing attributes",
    };
  }
  if (details.status === "absent") {
    return {
      pillClass: "qp-pill qp-pill-warn",
      label: "ABSENT",
      summary: "No pqc_hybrid_verify event emitted in tx_response.events",
    };
  }
  return {
    pillClass: "qp-pill qp-pill-idle",
    label: "UNKNOWN",
    summary: "tx_response.events unavailable",
  };
}

function formatPqcPolicy(details: PqcChainVerificationDetails): string {
  const p = details.policyEvent;
  if (!p) {
    return "Not present in tx_response.events";
  }
  const parts = [
    p.algorithmId ? `algorithm=${p.algorithmId}` : null,
    p.keyType ? `key_type=${p.keyType}` : null,
    p.hybridMode ? `hybrid_mode=${p.hybridMode}` : null,
    p.status ? `status=${p.status}` : null,
  ].filter((x): x is string => Boolean(x));
  return parts.length > 0 ? parts.join(" · ") : "Present (no attributes)";
}

function statusMeta(status: VerifyProofResult["status"]): {
  alertClass: string;
  pillClass: string;
  label: string;
  docBadge: string | null;
} {
  if (status === "VERIFIED") {
    return {
      alertClass: "qp-alert qp-alert-ok",
      pillClass: "qp-pill qp-pill-ok",
      label: "VERIFIED ON DIANA TESTNET",
      docBadge: "DOCUMENT SHA-256 VERIFIED",
    };
  }
  if (
    status === "NOT_FOUND" ||
    status === "PENDING_CONFIRMATION" ||
    status === "INCOMPLETE"
  ) {
    return {
      alertClass: "qp-alert qp-alert-warn",
      pillClass: "qp-pill qp-pill-warn",
      label:
        status === "INCOMPLETE"
          ? "INCOMPLETE / UNKNOWN"
          : status.replaceAll("_", " "),
      docBadge: null,
    };
  }
  return {
    alertClass: "qp-alert qp-alert-err",
    pillClass: "qp-pill qp-pill-err",
    label: status.replaceAll("_", " "),
    docBadge: null,
  };
}

function txInspectionMeta(status: InspectProofTxResult["status"]): {
  alertClass: string;
  pillClass: string;
  label: string;
} {
  if (status === "ON_CHAIN_RECORD_VERIFIED") {
    return {
      alertClass: "qp-alert qp-alert-warn",
      pillClass: "qp-pill qp-pill-orange",
      label: "ON-CHAIN RECORD VERIFIED",
    };
  }
  if (status === "NOT_FOUND") {
    return {
      alertClass: "qp-alert qp-alert-warn",
      pillClass: "qp-pill qp-pill-warn",
      label: "NOT FOUND",
    };
  }
  return {
    alertClass: "qp-alert qp-alert-err",
    pillClass: "qp-pill qp-pill-err",
    label: status.replaceAll("_", " "),
  };
}

export function VerifyProofCard({
  selectedTxHash,
  initialUrlTxHash,
  initialUrlTxError,
}: {
  selectedTxHash?: string;
  initialUrlTxHash?: string | null;
  initialUrlTxError?: string | null;
}): JSX.Element {
  const client = useMemo(() => getQoreClient(), []);
  const [docHash, setDocHash] = useState<DocumentHashResult | null>(null);
  const [txHashInput, setTxHashInput] = useState(
    () => initialUrlTxHash ?? selectedTxHash ?? "",
  );
  const [dragging, setDragging] = useState(false);
  const [hashing, setHashing] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verification, setVerification] = useState<VerifyProofResult | null>(
    null,
  );
  const [txInspection, setTxInspection] = useState<InspectProofTxResult | null>(
    null,
  );
  const [tamperSim, setTamperSim] = useState<LocalTamperSimulationResult | null>(
    null,
  );
  const [simulating, setSimulating] = useState(false);
  const [copiedTxHash, setCopiedTxHash] = useState<string | null>(null);
  const [fallbackShareUrl, setFallbackShareUrl] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const prevSelectedTxRef = useRef<string | undefined>(selectedTxHash);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!selectedTxHash) {
      prevSelectedTxRef.current = selectedTxHash;
      return;
    }
    const changedAfterMount = prevSelectedTxRef.current !== selectedTxHash;
    prevSelectedTxRef.current = selectedTxHash;
    setTxHashInput(selectedTxHash);
    if (changedAfterMount) {
      // Invalidate any in-flight check and clear stale results from another tx.
      requestSeqRef.current += 1;
      setVerifying(false);
      setSimulating(false);
      setVerification(null);
      setTxInspection(null);
      setTamperSim(null);
      setError(null);
      setFallbackShareUrl(null);
      setCopyError(null);
    }
  }, [selectedTxHash]);

  useEffect(() => {
    if (initialUrlTxError) {
      requestSeqRef.current += 1;
      setVerifying(false);
      setSimulating(false);
      setError(initialUrlTxError);
      setVerification(null);
      setTxInspection(null);
      setTamperSim(null);
      setFallbackShareUrl(null);
      return;
    }
    if (!initialUrlTxHash) return;

    const seq = ++requestSeqRef.current;
    let cancelled = false;
    setTxHashInput(initialUrlTxHash);
    setError(null);
    setVerification(null);
    setTxInspection(null);
    setTamperSim(null);
    setFallbackShareUrl(null);
    setCopyError(null);
    setVerifying(true);

    void inspectProofTxByHash({
      txHash: initialUrlTxHash,
      client,
    })
      .then((res) => {
        if (!cancelled && seq === requestSeqRef.current) {
          setTxInspection(res);
        }
      })
      .catch((err) => {
        if (!cancelled && seq === requestSeqRef.current) {
          setError(
            toSafeUiErrorMessage(
              err,
              "Unable to inspect transaction on Diana Testnet.",
            ),
          );
        }
      })
      .finally(() => {
        if (!cancelled && seq === requestSeqRef.current) {
          setVerifying(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [client, initialUrlTxHash, initialUrlTxError]);

  async function processSelectedFile(file: File | undefined): Promise<void> {
    requestSeqRef.current += 1;
    setVerifying(false);
    setSimulating(false);
    setError(null);
    setVerification(null);
    setTxInspection(null);
    setTamperSim(null);
    setFallbackShareUrl(null);
    setCopyError(null);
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
    if (!hashing && !verifying) {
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
    if (hashing || verifying) return;
    void processSelectedFile(e.dataTransfer.files?.[0]);
  }

  async function runTxInspection(rawTxHash: string): Promise<void> {
    const normalized = normalizeTxHash(rawTxHash);
    if (!normalized) {
      setError("Expected a 64-character hexadecimal transaction hash.");
      return;
    }
    const seq = ++requestSeqRef.current;
    setTxHashInput(normalized);
    setError(null);
    setVerification(null);
    setTxInspection(null);
    setTamperSim(null);
    setFallbackShareUrl(null);
    setCopyError(null);
    setVerifying(true);
    try {
      const res = await inspectProofTxByHash({
        txHash: normalized,
        client,
      });
      if (seq === requestSeqRef.current) {
        setTxInspection(res);
      }
    } catch (err) {
      if (seq === requestSeqRef.current) {
        setError(
          toSafeUiErrorMessage(
            err,
            "Unable to inspect proof transaction on Diana Testnet.",
          ),
        );
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setVerifying(false);
      }
    }
  }

  async function handleInspectSample(): Promise<void> {
    await runTxInspection(DIANA_SAMPLE_PROOF_TX_HASH);
  }

  async function handleRunTamperSimulation(): Promise<void> {
    const seq = ++requestSeqRef.current;
    setVerifying(false);
    setError(null);
    setVerification(null);
    setTxInspection(null);
    setTamperSim(null);
    setFallbackShareUrl(null);
    setCopyError(null);
    setSimulating(true);
    try {
      const response = await fetch(DUMMY_SAMPLE_DOCUMENT_PATH, {
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      const sim = await runLocalTamperSimulation(bytes, {
        fileName: "sample-qoreproof-demo.pdf",
      });
      if (seq === requestSeqRef.current) {
        setTamperSim(sim);
      }
    } catch {
      if (seq === requestSeqRef.current) {
        setError(
          "Unable to load the fictional sample PDF for local tamper simulation.",
        );
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setSimulating(false);
      }
    }
  }

  async function handleCopyShareLink(txHash: string): Promise<void> {
    setCopyError(null);
    setFallbackShareUrl(null);
    try {
      const { url, copied } = await copyTxShareLink(txHash);
      if (copied) {
        setCopiedTxHash(txHash);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedTxHash((prev) => (prev === txHash ? null : prev));
        }, 2000);
      } else {
        setCopiedTxHash(null);
        setFallbackShareUrl(url);
      }
    } catch (err) {
      setCopyError(
        toSafeUiErrorMessage(err, "Unable to build shareable link for this transaction."),
      );
    }
  }

  async function handleVerify(): Promise<void> {
    const trimmedTx = txHashInput.trim();
    if (!docHash) {
      if (trimmedTx) {
        await runTxInspection(trimmedTx);
      }
      return;
    }
    const seq = ++requestSeqRef.current;
    setError(null);
    setVerification(null);
    setTxInspection(null);
    setTamperSim(null);
    setFallbackShareUrl(null);
    setCopyError(null);
    setVerifying(true);
    try {
      const res = trimmedTx
        ? await verifyProofByTxHash({
            sha256Hex: docHash.sha256Hex,
            txHash: trimmedTx,
            client,
          })
        : await verifyProofByDocument({
            sha256Hex: docHash.sha256Hex,
            client,
          });
      if (seq === requestSeqRef.current) {
        setVerification(res);
      }
    } catch (err) {
      if (seq === requestSeqRef.current) {
        setError(
          toSafeUiErrorMessage(
            err,
            "Unable to verify proof against Diana Testnet.",
          ),
        );
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setVerifying(false);
      }
    }
  }

  function renderRecordDetails(
    record: OnChainProofRecord,
    allowShareLink: boolean,
  ): JSX.Element {
    return (
      <>
        <div className="qp-kv-grid" style={{ marginTop: "0.75rem" }}>
          <div className="qp-kv-item">
            <div className="qp-kv-label">Tx Hash</div>
            <div className="qp-kv-val">
              <code className="qp-code">{record.txHash}</code>
            </div>
          </div>
          <div className="qp-kv-item">
            <div className="qp-kv-label">Block Height &amp; Timestamp</div>
            <div className="qp-kv-val">
              {record.height} &middot; {record.timestamp ?? "n/a"}
            </div>
          </div>
          <div className="qp-kv-item">
            <div className="qp-kv-label">Issuer</div>
            <div className="qp-kv-val">
              <code className="qp-code" title={record.issuerAddress ?? undefined}>
                {record.issuerAddress ? truncateAddress(record.issuerAddress) : "n/a"}
              </code>
            </div>
          </div>
          <div className="qp-kv-item">
            <div className="qp-kv-label">Anchor Recipient</div>
            <div className="qp-kv-val">
              <code className="qp-code">{record.recipientAddress ?? "n/a"}</code>
            </div>
          </div>
          <div className="qp-kv-item">
            <div className="qp-kv-label">On-Chain Memo SHA-256</div>
            <div className="qp-kv-val">
              <code className="qp-code">{record.memo.h}</code>
            </div>
          </div>
          <div className="qp-kv-item">
            <div className="qp-kv-label">Recorded File Metadata</div>
            <div className="qp-kv-val">
              {record.memo.s} bytes{record.memo.n ? ` · ${record.memo.n}` : ""}
            </div>
          </div>
          <div className="qp-kv-item">
            <div className="qp-kv-label">Tx PQC Extension (extension_options)</div>
            <div className="qp-kv-val">
              {formatPqcEvidence(record.pqcEvidenceStatus)}
            </div>
          </div>
          <div className="qp-kv-item">
            <div className="qp-kv-label">Chain PQC Verification (pqc_hybrid_verify)</div>
            <div
              className="qp-kv-val"
              style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}
            >
              {(() => {
                const meta = pqcVerifyMeta(record.pqcVerifyEvent);
                return (
                  <>
                    <span className={meta.pillClass}>{meta.label}</span>
                    <span>{meta.summary}</span>
                  </>
                );
              })()}
            </div>
          </div>
          <div className="qp-kv-item">
            <div className="qp-kv-label">Chain PQC Policy (pqc_verify)</div>
            <div className="qp-kv-val">
              {formatPqcPolicy(record.pqcVerifyEvent)}
            </div>
          </div>
        </div>
        {allowShareLink && (
          <div className="qp-btn-row" style={{ marginTop: "0.75rem" }}>
            <button
              type="button"
              onClick={() => void handleCopyShareLink(record.txHash)}
              className="qp-btn qp-btn-sm"
            >
              {copiedTxHash === record.txHash ? "Copied Share Link!" : "Copy Share Link"}
            </button>
          </div>
        )}
      </>
    );
  }

  function renderSha256Comparison(params: {
    expectedLabel: string;
    expectedSha256: string;
    expectedAnchor: string | null;
    computedLabel: string;
    computedSha256: string;
    computedAnchor: string;
    matched: boolean;
  }): JSX.Element {
    return (
      <div className="qp-compare-grid" aria-label="SHA-256 hash comparison">
        <div className="qp-compare-card is-expected">
          <div className="qp-kv-label">{params.expectedLabel}</div>
          <div className="qp-kv-val">
            <code className="qp-code">{params.expectedSha256}</code>
          </div>
          {params.expectedAnchor && (
            <div className="qp-metric-meta">
              Anchor:{" "}
              <code className="qp-code">{truncateAddress(params.expectedAnchor)}</code>
            </div>
          )}
        </div>
        <div
          className={`qp-compare-card ${params.matched ? "is-expected" : "is-mismatch"}`}
        >
          <div className="qp-kv-label">{params.computedLabel}</div>
          <div className="qp-kv-val">
            <code className="qp-code">{params.computedSha256}</code>
          </div>
          <div className="qp-metric-meta">
            Derived Anchor:{" "}
            <code className="qp-code">{truncateAddress(params.computedAnchor)}</code>
          </div>
        </div>
      </div>
    );
  }

  const badge = verification ? statusMeta(verification.status) : null;
  const txBadge = txInspection ? txInspectionMeta(txInspection.status) : null;

  return (
    <section aria-label="Verify document proof" className="qp-card">
      <div className="qp-card-header">
        <div>
          <h2 className="qp-card-title">Verify Document Proof</h2>
          <p className="qp-card-desc">
            Re-upload any document to verify its SHA-256 locally, or inspect any Diana
            Testnet transaction hash read-only without a wallet.
          </p>
        </div>
        <span className="qp-pill qp-pill-idle">Read-Only REST Audit</span>
      </div>

      <div className="qp-subpanel" style={{ marginBottom: "0.95rem", marginTop: 0 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "0.75rem",
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "grid", gap: "0.25rem" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
              <span className="qp-pill qp-pill-orange">LIVE TESTNET SAMPLE</span>
              <strong>Diana Testnet Anchored Proof</strong>
            </div>
            <div style={{ fontSize: "0.82rem", color: "var(--text-secondary)" }}>
              Read-only audit of live tx{" "}
              <code className="qp-code">{truncateAddress(DIANA_SAMPLE_PROOF_TX_HASH, 10, 8)}</code>{" "}
              (height 11037575) — no wallet or file upload needed.
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleInspectSample()}
            disabled={hashing || verifying || simulating}
            className="qp-btn qp-btn-sm"
          >
            {verifying ? "Querying Diana Testnet…" : "Inspect Live Testnet Sample"}
          </button>
        </div>

        <hr
          style={{
            border: 0,
            borderTop: "1px solid var(--border-subtle)",
            margin: "0.75rem 0",
          }}
        />

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "0.75rem",
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "grid", gap: "0.25rem" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
              <span className="qp-pill qp-pill-warn">LOCAL TAMPERING SIMULATION</span>
              <strong>Original vs. 1-Byte Modified Dummy PDF</strong>
            </div>
            <div style={{ fontSize: "0.82rem", color: "var(--text-secondary)" }}>
              Uses fictional dummy fixture{" "}
              <code className="qp-code">sample-qoreproof-demo.pdf</code> (local
              simulation only — not broadcast on-chain).
            </div>
          </div>
          <div className="qp-btn-row">
            <button
              type="button"
              onClick={() => void handleRunTamperSimulation()}
              disabled={hashing || verifying || simulating}
              className="qp-btn qp-btn-sm"
            >
              {simulating ? "Simulating SHA-256…" : "Run Original vs. Tampered Demo"}
            </button>
            <a
              href={DUMMY_SAMPLE_DOCUMENT_PATH}
              download="sample-qoreproof-demo.pdf"
              className="qp-btn qp-btn-sm"
              style={{ textDecoration: "none" }}
            >
              Download Dummy PDF
            </a>
          </div>
        </div>
      </div>

      <div>
        <label htmlFor="verify-proof-file" className="qp-label">
          Document to verify (max {MAX_DOCUMENT_BYTES / (1024 * 1024)} MiB)
        </label>
        <div
          className={`qp-dropzone ${dragging ? "is-dragging" : ""}`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <input
            id="verify-proof-file"
            type="file"
            className="qp-dropzone-input"
            onChange={(e) => void handleFileChange(e)}
            disabled={hashing || verifying}
          />
          <div className="qp-dropzone-title">
            {hashing
              ? "Computing SHA-256 locally…"
              : docHash
                ? `Selected: ${docHash.fileName} (${docHash.fileSize} bytes)`
                : "Drop document to verify or click to browse"}
          </div>
          <div className="qp-dropzone-hint">
            Verified independently from transaction memo and hash-derived anchor address
          </div>
        </div>
      </div>

      <div style={{ marginTop: "0.95rem" }}>
        <label htmlFor="verify-tx-hash" className="qp-label">
          Transaction Hash (inspect tx record alone or pair with a local document)
        </label>
        <input
          id="verify-tx-hash"
          className="qp-input"
          value={txHashInput}
          onChange={(e) => setTxHashInput(e.target.value)}
          placeholder="64-hex tx hash (optional if verifying by document alone)"
        />
      </div>

      {docHash && (
        <div className="qp-subpanel">
          <div className="qp-kv-grid">
            <div className="qp-kv-item">
              <div className="qp-kv-label">Local SHA-256</div>
              <div className="qp-kv-val">
                <code className="qp-code">{docHash.sha256Hex}</code>
              </div>
            </div>
            <div className="qp-kv-item">
              <div className="qp-kv-label">Deterministic Hash-Derived Anchor Address</div>
              <div className="qp-kv-val">
                <code className="qp-code">{docHash.anchorAddress}</code>
              </div>
            </div>
          </div>
        </div>
      )}

      <div style={{ marginTop: "0.95rem" }}>
        <button
          type="button"
          onClick={() => void handleVerify()}
          disabled={(!docHash && !txHashInput.trim()) || hashing || verifying || simulating}
          className="qp-btn qp-btn-primary"
        >
          {verifying
            ? "Querying Diana Testnet…"
            : docHash
              ? txHashInput.trim()
                ? "Verify Document + Tx Hash"
                : "Verify by Document Alone"
              : "Inspect On-Chain Tx (No File)"}
        </button>
      </div>

      {verification && badge && (
        <div role="status" className={badge.alertClass}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
            <span className={badge.pillClass}>{badge.label}</span>
            {badge.docBadge && (
              <span className="qp-pill qp-pill-ok">{badge.docBadge}</span>
            )}
            {verification.record?.txHash === DIANA_SAMPLE_PROOF_TX_HASH && (
              <span className="qp-pill qp-pill-orange">LIVE TESTNET SAMPLE</span>
            )}
          </div>
          <p className="qp-alert-body">{verification.reason}</p>

          {verification.status === "HASH_MISMATCH" &&
            verification.record &&
            renderSha256Comparison({
              expectedLabel: "Anchored On-Chain SHA-256",
              expectedSha256: verification.record.memo.h,
              expectedAnchor: verification.record.recipientAddress,
              computedLabel: "Locally Computed SHA-256",
              computedSha256: verification.sha256Hex,
              computedAnchor: verification.expectedAnchorAddress,
              matched: false,
            })}

          {verification.record &&
            renderRecordDetails(
              verification.record,
              verification.status === "VERIFIED",
            )}

          {verification.matches.length > 1 && (
            <p className="qp-alert-body" style={{ fontSize: "0.82rem" }}>
              Total matching on-chain proof transactions found:{" "}
              {verification.matches.length}
            </p>
          )}
          {verification.status === "VERIFIED" &&
            verification.paginationComplete === false && (
              <div className="qp-alert qp-alert-warn" style={{ marginTop: "0.65rem" }}>
                Note: Pagination was capped/incomplete; additional matching proofs may
                exist on later pages.
              </div>
            )}
        </div>
      )}

      {txInspection && txBadge && (
        <div role="status" className={txBadge.alertClass}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
            <span className={txBadge.pillClass}>{txBadge.label}</span>
            {txInspection.status === "ON_CHAIN_RECORD_VERIFIED" && (
              <span className="qp-pill qp-pill-idle">
                DOCUMENT SHA-256 NOT CHECKED (NO FILE)
              </span>
            )}
            {txInspection.txHash === DIANA_SAMPLE_PROOF_TX_HASH && (
              <span className="qp-pill qp-pill-orange">LIVE TESTNET SAMPLE</span>
            )}
          </div>
          <p className="qp-alert-body">{txInspection.reason}</p>

          {txInspection.record &&
            renderRecordDetails(
              txInspection.record,
              txInspection.status === "ON_CHAIN_RECORD_VERIFIED",
            )}
        </div>
      )}

      {tamperSim && (
        <div role="status" className="qp-card" style={{ marginTop: "0.95rem" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.55rem", flexWrap: "wrap" }}>
            <span className="qp-pill qp-pill-warn">LOCAL TAMPERING SIMULATION</span>
            <span className="qp-pill qp-pill-idle">FICTIONAL DUMMY SAMPLE PDF</span>
          </div>
          <p className="qp-alert-body">
            Demonstrates how changing <strong>1 byte</strong> (offset{" "}
            <code className="qp-code">{tamperSim.byteOffset}</code>:{" "}
            <code className="qp-code">
              0x{tamperSim.originalByte.toString(16).padStart(2, "0")}
            </code>{" "}
            &rarr;{" "}
            <code className="qp-code">
              0x{tamperSim.modifiedByte.toString(16).padStart(2, "0")}
            </code>
            , size unchanged at {tamperSim.byteLength} bytes) changes the SHA-256 digest
            completely. Generated locally in memory — never signed, broadcast, or claimed
            as an on-chain transaction.
          </p>

          <div className="qp-alert qp-alert-ok" style={{ marginTop: "0.75rem" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
              <span className="qp-pill qp-pill-ok">ORIGINAL DOCUMENT MATCH</span>
              <span className="qp-pill qp-pill-idle">SIMULATED BASELINE CHECK</span>
            </div>
            <p className="qp-alert-body">
              Unmodified <code className="qp-code">sample-qoreproof-demo.pdf</code>{" "}
              matches its deterministic reference SHA-256 digest.
            </p>
            {renderSha256Comparison({
              expectedLabel: "Simulated Reference SHA-256",
              expectedSha256: tamperSim.referenceSha256Hex,
              expectedAnchor: tamperSim.referenceAnchorAddress,
              computedLabel: "Original Locally Computed SHA-256",
              computedSha256: tamperSim.originalCheck.sha256Hex,
              computedAnchor: tamperSim.originalCheck.anchorAddress,
              matched: tamperSim.originalCheck.status === "VERIFIED",
            })}
          </div>

          <div className="qp-alert qp-alert-err" style={{ marginTop: "0.75rem" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
              <span className="qp-pill qp-pill-err">HASH MISMATCH</span>
              <span className="qp-pill qp-pill-warn">LOCAL TAMPERING SIMULATION</span>
            </div>
            <p className="qp-alert-body">
              1-byte locally modified copy fails verification against the baseline proof
              hash (the reference digest stays valid, while this modified file is rejected).
            </p>
            {renderSha256Comparison({
              expectedLabel: "Simulated Reference SHA-256",
              expectedSha256: tamperSim.referenceSha256Hex,
              expectedAnchor: tamperSim.referenceAnchorAddress,
              computedLabel: "Modified Locally Computed SHA-256",
              computedSha256: tamperSim.tamperedCheck.sha256Hex,
              computedAnchor: tamperSim.tamperedCheck.anchorAddress,
              matched: tamperSim.tamperedCheck.status === "VERIFIED",
            })}
          </div>
        </div>
      )}

      {fallbackShareUrl && (
        <div role="status" className="qp-subpanel">
          <div className="qp-label">Copy Share Link manually (clipboard permission blocked):</div>
          <input
            type="text"
            readOnly
            value={fallbackShareUrl}
            aria-label="Shareable verification URL"
            className="qp-input"
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      )}

      {copyError && (
        <div role="alert" className="qp-alert qp-alert-warn">
          {copyError}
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
