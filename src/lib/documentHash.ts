import { bytesToBech32, isValidBech32 } from "@qorechain/sdk";

export const MAX_MEMO_UTF8_BYTES = 256;
export const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024; // 100 MiB in-browser safety cap
export const PROOF_MEMO_VERSION = 1;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;

export interface DocumentHashResult {
  sha256Hex: string;
  digestBytes: Uint8Array;
  anchorAddress: string;
  fileName: string;
  fileSize: number;
  computedAtSec: number;
}

export interface ProofMemoPayload {
  v: 1;
  h: string;
  s: number;
  t: number;
  n?: string;
}

export type DocumentHashErrorCode =
  | "FILE_TOO_LARGE"
  | "WEB_CRYPTO_UNAVAILABLE"
  | "INVALID_HASH"
  | "INVALID_METADATA"
  | "MEMO_TOO_LARGE";

export class DocumentHashError extends Error {
  readonly code: DocumentHashErrorCode;

  constructor(code: DocumentHashErrorCode, message: string) {
    super(message);
    this.name = "DocumentHashError";
    this.code = code;
  }
}

const textEncoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).length;
}

export function isValidSha256Hex(value: string): boolean {
  return SHA256_HEX_RE.test(value);
}

export function hexToBytes(hex: string): Uint8Array {
  if (!isValidSha256Hex(hex)) {
    throw new DocumentHashError(
      "INVALID_HASH",
      "Expected a 64-character lowercase SHA-256 hex digest.",
    );
  }
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function bytesToHexLower(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Derives the deterministic hash-derived anchor address (`qor1…`) from the first 20 bytes
 * of a 32-byte SHA-256 digest.
 */
export function deriveProofAnchorAddress(
  digestOrHex: Uint8Array | string,
): string {
  const bytes =
    typeof digestOrHex === "string" ? hexToBytes(digestOrHex) : digestOrHex;
  if (bytes.length !== 32) {
    throw new DocumentHashError(
      "INVALID_HASH",
      "SHA-256 digest must be exactly 32 bytes.",
    );
  }
  const anchor = bytesToBech32(bytes.slice(0, 20), "qor");
  if (!isValidBech32(anchor, "qor")) {
    throw new DocumentHashError(
      "INVALID_HASH",
      "Failed to derive a valid qor1 anchor address.",
    );
  }
  return anchor;
}

/**
 * Computes a SHA-256 digest locally in memory using Web Crypto API.
 */
export async function hashDocumentBytes(
  bytes: Uint8Array,
): Promise<{ sha256Hex: string; digestBytes: Uint8Array; anchorAddress: string }> {
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) {
    throw new DocumentHashError(
      "FILE_TOO_LARGE",
      `Document exceeds the ${MAX_DOCUMENT_BYTES / (1024 * 1024)} MiB browser hashing limit.`,
    );
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new DocumentHashError(
      "WEB_CRYPTO_UNAVAILABLE",
      "Web Crypto API (crypto.subtle) is unavailable in this environment.",
    );
  }

  const normalized = new Uint8Array(bytes.byteLength);
  normalized.set(bytes);
  const hashBuffer = await subtle.digest("SHA-256", normalized.buffer);
  const digestBytes = new Uint8Array(hashBuffer);
  const sha256Hex = bytesToHexLower(digestBytes);
  const anchorAddress = deriveProofAnchorAddress(digestBytes);

  return { sha256Hex, digestBytes, anchorAddress };
}

/**
 * Hashes a browser File locally without uploading or persisting document contents.
 */
export async function hashDocumentFile(
  file: File,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<DocumentHashResult> {
  if (!Number.isSafeInteger(file.size) || file.size < 0) {
    throw new DocumentHashError("INVALID_METADATA", "Invalid file size.");
  }
  if (file.size > MAX_DOCUMENT_BYTES) {
    throw new DocumentHashError(
      "FILE_TOO_LARGE",
      `Document exceeds the ${MAX_DOCUMENT_BYTES / (1024 * 1024)} MiB browser hashing limit.`,
    );
  }

  const buffer = await file.arrayBuffer();
  const { sha256Hex, digestBytes, anchorAddress } = await hashDocumentBytes(
    new Uint8Array(buffer),
  );

  return {
    sha256Hex,
    digestBytes,
    anchorAddress,
    fileName: file.name,
    fileSize: file.size,
    computedAtSec: nowSec,
  };
}

function sanitizeFileName(raw: string): string {
  return raw.replace(CONTROL_CHARS_RE, "").trim();
}

/**
 * Encodes compact public QoreProof memo JSON strictly within 256 UTF-8 bytes.
 * Filename metadata is optional and excluded by default (`includeFileName = false`).
 */
export function encodeProofMemo(params: {
  sha256Hex: string;
  fileSize: number;
  timestampSec: number;
  fileName?: string;
  includeFileName?: boolean;
}): { memo: string; payload: ProofMemoPayload; byteLength: number; fileNameTruncated: boolean } {
  const {
    sha256Hex,
    fileSize,
    timestampSec,
    fileName,
    includeFileName = false,
  } = params;

  if (!isValidSha256Hex(sha256Hex)) {
    throw new DocumentHashError(
      "INVALID_HASH",
      "Proof memo requires a valid 64-character lowercase SHA-256 hex hash.",
    );
  }
  if (!Number.isSafeInteger(fileSize) || fileSize < 0) {
    throw new DocumentHashError(
      "INVALID_METADATA",
      "File size must be a non-negative safe integer.",
    );
  }
  if (!Number.isSafeInteger(timestampSec) || timestampSec <= 0) {
    throw new DocumentHashError(
      "INVALID_METADATA",
      "Timestamp must be a positive Unix timestamp in seconds.",
    );
  }

  const basePayload: ProofMemoPayload = {
    v: PROOF_MEMO_VERSION,
    h: sha256Hex,
    s: fileSize,
    t: timestampSec,
  };
  const baseMemo = JSON.stringify(basePayload);
  const baseBytes = utf8ByteLength(baseMemo);

  if (baseBytes > MAX_MEMO_UTF8_BYTES) {
    throw new DocumentHashError(
      "MEMO_TOO_LARGE",
      `Base proof memo exceeds ${MAX_MEMO_UTF8_BYTES} UTF-8 bytes.`,
    );
  }

  if (!includeFileName || !fileName) {
    return {
      memo: baseMemo,
      payload: basePayload,
      byteLength: baseBytes,
      fileNameTruncated: false,
    };
  }

  const cleanName = sanitizeFileName(fileName);
  if (!cleanName) {
    return {
      memo: baseMemo,
      payload: basePayload,
      byteLength: baseBytes,
      fileNameTruncated: false,
    };
  }

  // Fit as many complete Unicode code points as possible within the 256-byte UTF-8 budget.
  let acceptedName = "";
  let fileNameTruncated = false;
  for (const ch of cleanName) {
    const candidatePayload: ProofMemoPayload = {
      ...basePayload,
      n: acceptedName + ch,
    };
    const candidateMemo = JSON.stringify(candidatePayload);
    if (utf8ByteLength(candidateMemo) <= MAX_MEMO_UTF8_BYTES) {
      acceptedName += ch;
    } else {
      fileNameTruncated = true;
      break;
    }
  }

  const finalPayload: ProofMemoPayload = acceptedName
    ? { ...basePayload, n: acceptedName }
    : basePayload;
  const finalMemo = JSON.stringify(finalPayload);
  const finalBytes = utf8ByteLength(finalMemo);

  if (finalBytes > MAX_MEMO_UTF8_BYTES) {
    throw new DocumentHashError(
      "MEMO_TOO_LARGE",
      `Encoded proof memo exceeds ${MAX_MEMO_UTF8_BYTES} UTF-8 bytes.`,
    );
  }

  return {
    memo: finalMemo,
    payload: finalPayload,
    byteLength: finalBytes,
    fileNameTruncated,
  };
}

/**
 * Strictly parses and validates an on-chain QoreProof memo string.
 * Returns `null` if the memo is not valid QoreProof v1 metadata or exceeds 256 UTF-8 bytes.
 */
export function parseProofMemo(rawMemo: unknown): ProofMemoPayload | null {
  if (typeof rawMemo !== "string") return null;
  if (!rawMemo || utf8ByteLength(rawMemo) > MAX_MEMO_UTF8_BYTES) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawMemo);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;
  if (record.v !== PROOF_MEMO_VERSION) return null;
  if (typeof record.h !== "string" || !isValidSha256Hex(record.h)) return null;
  if (
    typeof record.s !== "number" ||
    !Number.isSafeInteger(record.s) ||
    record.s < 0
  ) {
    return null;
  }
  if (
    typeof record.t !== "number" ||
    !Number.isSafeInteger(record.t) ||
    record.t <= 0
  ) {
    return null;
  }
  if (record.n !== undefined && typeof record.n !== "string") {
    return null;
  }

  return {
    v: PROOF_MEMO_VERSION,
    h: record.h,
    s: record.s,
    t: record.t,
    ...(record.n !== undefined ? { n: record.n } : {}),
  };
}

export interface ModifiedCopyResult {
  modifiedBytes: Uint8Array;
  byteOffset: number;
  originalByte: number;
  modifiedByte: number;
}

export interface LocalTamperSimulationResult {
  byteLength: number;
  byteOffset: number;
  originalByte: number;
  modifiedByte: number;
  referenceSha256Hex: string;
  referenceAnchorAddress: string;
  referenceMemo: ProofMemoPayload;
  originalCheck: {
    sha256Hex: string;
    anchorAddress: string;
    status: "VERIFIED" | "HASH_MISMATCH";
  };
  tamperedCheck: {
    sha256Hex: string;
    anchorAddress: string;
    status: "VERIFIED" | "HASH_MISMATCH";
  };
}

function verifyLocalDigestAgainstReference(params: {
  computedSha256Hex: string;
  computedAnchorAddress: string;
  referenceSha256Hex: string;
  referenceAnchorAddress: string;
}): "VERIFIED" | "HASH_MISMATCH" {
  return params.computedSha256Hex === params.referenceSha256Hex &&
    params.computedAnchorAddress === params.referenceAnchorAddress
    ? "VERIFIED"
    : "HASH_MISMATCH";
}

/**
 * Deterministically flips 1 byte (`byte ^ 0x01`) on a copied byte array
 * purely in memory for local tamper-detection simulations.
 */
export function createModifiedCopyBytes(
  originalBytes: Uint8Array,
  byteOffset: number = originalBytes.length - 1,
): ModifiedCopyResult {
  if (originalBytes.length === 0) {
    throw new DocumentHashError(
      "INVALID_METADATA",
      "Document must contain at least 1 byte to demonstrate modification.",
    );
  }
  const offset = Math.max(0, Math.min(originalBytes.length - 1, byteOffset));
  const modifiedBytes = new Uint8Array(originalBytes);
  const originalByte = modifiedBytes[offset];
  const modifiedByte = originalByte ^ 0x01;
  modifiedBytes[offset] = modifiedByte;
  return {
    modifiedBytes,
    byteOffset: offset,
    originalByte,
    modifiedByte,
  };
}

/**
 * Runs a strictly local Original vs 1-Byte Modified SHA-256 simulation against a
 * deterministic v1 reference digest. Never mocks or submits blockchain responses.
 */
export async function runLocalTamperSimulation(
  originalBytes: Uint8Array,
  options?: { byteOffset?: number; fileName?: string; timestampSec?: number },
): Promise<LocalTamperSimulationResult> {
  const originalDigest = await hashDocumentBytes(originalBytes);
  const mod = createModifiedCopyBytes(originalBytes, options?.byteOffset);
  const tamperedDigest = await hashDocumentBytes(mod.modifiedBytes);
  const encoded = encodeProofMemo({
    sha256Hex: originalDigest.sha256Hex,
    fileSize: originalBytes.byteLength,
    timestampSec: options?.timestampSec ?? Math.floor(Date.now() / 1000),
    fileName: options?.fileName,
    includeFileName: Boolean(options?.fileName),
  });

  return {
    byteLength: originalBytes.byteLength,
    byteOffset: mod.byteOffset,
    originalByte: mod.originalByte,
    modifiedByte: mod.modifiedByte,
    referenceSha256Hex: encoded.payload.h,
    referenceAnchorAddress: originalDigest.anchorAddress,
    referenceMemo: encoded.payload,
    originalCheck: {
      sha256Hex: originalDigest.sha256Hex,
      anchorAddress: originalDigest.anchorAddress,
      status: verifyLocalDigestAgainstReference({
        computedSha256Hex: originalDigest.sha256Hex,
        computedAnchorAddress: originalDigest.anchorAddress,
        referenceSha256Hex: encoded.payload.h,
        referenceAnchorAddress: originalDigest.anchorAddress,
      }),
    },
    tamperedCheck: {
      sha256Hex: tamperedDigest.sha256Hex,
      anchorAddress: tamperedDigest.anchorAddress,
      status: verifyLocalDigestAgainstReference({
        computedSha256Hex: tamperedDigest.sha256Hex,
        computedAnchorAddress: tamperedDigest.anchorAddress,
        referenceSha256Hex: encoded.payload.h,
        referenceAnchorAddress: originalDigest.anchorAddress,
      }),
    },
  };
}
