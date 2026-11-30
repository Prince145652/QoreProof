import { useEffect, useMemo, useState, type ChangeEvent, type DragEvent } from "react";

import {
  hashDocumentFile,
  MAX_DOCUMENT_BYTES,
  type DocumentHashResult,
} from "../lib/documentHash.js";
import {
  ProofRegistryError,
  toSafeUiErrorMessage,
  verifyProofByDocument,
  verifyProofByTxHash,
  type VerifyProofResult,
} from "../lib/proofRegistry.js";
import { getQoreClient } from "../lib/qoreClient.js";
import { truncateAddress } from "../lib/qorexWallet.js";

function formatPqcEvidence(status: "present" | "absent" | "unknown"): string {
  if (status === "present") {
    return "Present (/qorechain.pqc.v1.PQCHybridSignature)";
  }
  if (status === "absent") {
    return "Absent (no PQCHybridSignature in tx extension_options)";
  }
  return "Unknown";
}

function statusMeta(status: VerifyProofResult["status"]): {
  alertClass: string;
  pillClass: string;
  label: string;
} {
  if (status === "VERIFIED") {
    return {
      alertClass: "qp-alert qp-alert-ok",
      pillClass: "qp-pill qp-pill-ok",
      label: "VERIFIED ON DIANA TESTNET",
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
}: {
  selectedTxHash?: string;
}): JSX.Element {
  const client = useMemo(() => getQoreClient(), []);
  const [docHash, setDocHash] = useState<DocumentHashResult | null>(null);
  const [txHashInput, setTxHashInput] = useState("");
  const [dragging, setDragging] = useState(false);
  const [hashing, setHashing] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verification, setVerification] = useState<VerifyProofResult | null>(
    null,
  );

  useEffect(() => {
    if (selectedTxHash) {
      setTxHashInput(selectedTxHash);
    }
  }, [selectedTxHash]);

  async function processSelectedFile(file: File | undefined): Promise<void> {
    setError(null);
    setVerification(null);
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

  async function handleVerify(): Promise<void> {
    if (!docHash) return;
    setError(null);
    setVerification(null);
    setVerifying(true);
    try {
      const trimmedTx = txHashInput.trim();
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
      setVerification(res);
    } catch (err) {
      if (err instanceof ProofRegistryError) {
        setError(err.message);
      } else {
        setError("Unable to verify proof against Diana Testnet.");
      }
    } finally {
      setVerifying(false);
    }
  }

  const badge = verification ? statusMeta(verification.status) : null;

  return (
    <section aria-label="Verify document proof" className="qp-card">
      <div className="qp-card-header">
        <div>
          <h2 className="qp-card-title">Verify Document Proof</h2>
          <p className="qp-card-desc">
            Re-upload any document to calculate its SHA-256 hash locally and verify it
            against Diana Testnet (no wallet connection required).
          </p>
        </div>
        <span className="qp-pill qp-pill-idle">Read-Only REST Audit</span>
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
          Transaction Hash (optional — leave blank for document-only verification)
        </label>
        <input
          id="verify-tx-hash"
          className="qp-input"
          value={txHashInput}
          onChange={(e) => setTxHashInput(e.target.value)}
          placeholder="64-hex tx hash (optional)"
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
          disabled={!docHash || hashing || verifying}
          className="qp-btn qp-btn-primary"
        >
          {verifying
            ? "Querying Diana Testnet…"
            : txHashInput.trim()
              ? "Verify Document + Tx Hash"
              : "Verify by Document Alone"}
        </button>
      </div>

      {verification && badge && (
        <div role="status" className={badge.alertClass}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
            <span className={badge.pillClass}>{badge.label}</span>
          </div>
          <p className="qp-alert-body">{verification.reason}</p>

          {verification.record && (
            <div className="qp-kv-grid" style={{ marginTop: "0.75rem" }}>
              <div className="qp-kv-item">
                <div className="qp-kv-label">Tx Hash</div>
                <div className="qp-kv-val">
                  <code className="qp-code">{verification.record.txHash}</code>
                </div>
              </div>
              <div className="qp-kv-item">
                <div className="qp-kv-label">Block Height &amp; Timestamp</div>
                <div className="qp-kv-val">
                  {verification.record.height} &middot;{" "}
                  {verification.record.timestamp ?? "n/a"}
                </div>
              </div>
              <div className="qp-kv-item">
                <div className="qp-kv-label">Issuer</div>
                <div className="qp-kv-val">
                  <code
                    className="qp-code"
                    title={verification.record.issuerAddress ?? undefined}
                  >
                    {verification.record.issuerAddress
                      ? truncateAddress(verification.record.issuerAddress)
                      : "n/a"}
                  </code>
                </div>
              </div>
              <div className="qp-kv-item">
                <div className="qp-kv-label">Anchor Recipient</div>
                <div className="qp-kv-val">
                  <code className="qp-code">
                    {verification.record.recipientAddress ?? "n/a"}
                  </code>
                </div>
              </div>
              <div className="qp-kv-item">
                <div className="qp-kv-label">On-Chain Memo SHA-256</div>
                <div className="qp-kv-val">
                  <code className="qp-code">{verification.record.memo.h}</code>
                </div>
              </div>
              <div className="qp-kv-item">
                <div className="qp-kv-label">Recorded File Metadata</div>
                <div className="qp-kv-val">
                  {verification.record.memo.s} bytes
                  {verification.record.memo.n
                    ? ` · ${verification.record.memo.n}`
                    : ""}
                </div>
              </div>
              <div className="qp-kv-item">
                <div className="qp-kv-label">On-Chain PQC Extension Evidence</div>
                <div className="qp-kv-val">
                  {formatPqcEvidence(verification.record.pqcEvidenceStatus)}
                </div>
              </div>
            </div>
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

      {error && (
        <div role="alert" className="qp-alert qp-alert-err">
          {error}
        </div>
      )}
    </section>
  );
}
