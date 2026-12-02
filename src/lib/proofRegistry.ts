import {
  getQorexNative,
  hasCapability,
  isQorexIntegrationError,
  QORECHAIN_TESTNET_CHAIN_ID,
  qorexSignAndBroadcast,
  type QorexNativeProvider,
  type QorexShieldState,
  type QorexSignAndBroadcastRequest,
  type QorexSignAndBroadcastResult,
} from "@qorechain/qorex-types";
import {
  calculateFee,
  getTx,
  isValidBech32,
  msg,
  qorechainRegistry,
  QoreHttpError,
  QoreTxError,
  recommendedGasPriceUqor,
  searchTxs,
  waitForTx,
  type BalanceResponse,
  type GetTxResponse,
  type IncludedTx,
  type QoreChainClient,
  type SearchTxsResponse,
} from "@qorechain/sdk";

import {
  deriveProofAnchorAddress,
  DocumentHashError,
  encodeProofMemo,
  isValidSha256Hex,
  parseProofMemo,
  type ProofMemoPayload,
} from "./documentHash.js";
import type { QorexConnectionSnapshot } from "./qorexWallet.js";

export const ANCHOR_DENOM = "uqor";
export const ANCHOR_AMOUNT_UQOR = "1";
export const ANCHOR_AMOUNT_BIGINT = 1n;
export const DEFAULT_PROOF_GAS_LIMIT = 300_000;
export const UNKNOWN_FEE_DISPLAY_TEXT =
  "Exact fee unknown — QoreX will determine the final fee.";
export const ADVISORY_FEE_TIMEOUT_MS = 4_000;
export const SEARCH_PAGE_LIMIT = 50;
export const MAX_SEARCH_PAGE_LIMIT = 100;
export const MAX_SEARCH_PAGES = 100;
export const PQC_HYBRID_EXTENSION_TYPE = "/qorechain.pqc.v1.PQCHybridSignature";
export const PQC_VERIFY_EVENT_TYPE = "pqc_verify";
export const PQC_HYBRID_VERIFY_EVENT_TYPE = "pqc_hybrid_verify";
export const MSG_SEND_TYPE_URL = "/cosmos.bank.v1beta1.MsgSend";
export const DIANA_SAMPLE_PROOF_TX_HASH =
  "A02612F4B22557273E3ADB55803D5A06F6403433F50EC4D1E82E143AA0A170C5";
export const DUMMY_SAMPLE_DOCUMENT_PATH = "/sample-qoreproof-demo.pdf";

const TX_HASH_RE = /^[0-9a-fA-F]{64}$/;
const INTEGER_STR_RE = /^[0-9]+$/;

export type PqcEvidenceStatus = "present" | "absent" | "unknown";

export type PqcVerifyEventStatus =
  | "verified"
  | "failed"
  | "wrong_issuer"
  | "absent"
  | "malformed"
  | "unknown";

export interface PqcPolicyEventDetails {
  status: string | null;
  issuerAddress: string | null;
  keyType: string | null;
  algorithmId: string | null;
  hybridMode: string | null;
}

export interface PqcChainVerificationDetails {
  status: PqcVerifyEventStatus;
  rawStatus: string | null;
  issuerAddress: string | null;
  algorithmId: string | null;
  policyEvent: PqcPolicyEventDetails | null;
}

export type ProofVerificationStatus =
  | "VERIFIED"
  | "PENDING_CONFIRMATION"
  | "HASH_MISMATCH"
  | "TX_FAILED"
  | "INVALID_PROOF_TX"
  | "NOT_FOUND"
  | "INCOMPLETE";

export type ProofRegistryErrorCode =
  | "WALLET_NOT_CONNECTED"
  | "NATIVE_PROVIDER_UNAVAILABLE"
  | "CAPABILITY_UNSUPPORTED"
  | "WRONG_NETWORK"
  | "INSUFFICIENT_BALANCE"
  | "BALANCE_UNAVAILABLE"
  | "INVALID_INPUT"
  | "USER_REJECTED"
  | "BROADCAST_FAILED"
  | "NETWORK_UNAVAILABLE"
  | "TIMEOUT"
  | "HTTP_ERROR"
  | "MALFORMED_RESPONSE";

export class ProofRegistryError extends Error {
  readonly code: ProofRegistryErrorCode;

  constructor(code: ProofRegistryErrorCode, message: string) {
    super(message);
    this.name = "ProofRegistryError";
    this.code = code;
  }
}

export interface ProofAnchorPlan {
  chainId: typeof QORECHAIN_TESTNET_CHAIN_ID;
  senderAddress: string;
  anchorAddress: string;
  amount: { denom: typeof ANCHOR_DENOM; amount: typeof ANCHOR_AMOUNT_UQOR };
  gasLimit: number;
  memo: string;
  memoByteLength: number;
  fileNameTruncated: boolean;
  payload: ProofMemoPayload;
}

export interface OnChainProofRecord {
  txHash: string;
  height: number;
  timestamp: string | null;
  code: number;
  issuerAddress: string | null;
  recipientAddress: string | null;
  amountUqor: string | null;
  gasUsed: string | null;
  gasWanted: string | null;
  memo: ProofMemoPayload;
  /** Extension presence in tx.body.extension_options (not node verification proof). */
  pqcEvidenceStatus: PqcEvidenceStatus;
  /** Node-emitted PQC verification evidence from tx_response.events. */
  pqcVerifyEvent: PqcChainVerificationDetails;
}

export interface AnchorProofResult {
  txHash: string;
  walletCode: number;
  shieldState: QorexShieldState | "unknown";
  verificationStatus: "VERIFIED" | "PENDING_CONFIRMATION";
  plan: ProofAnchorPlan;
  verifiedRecord: OnChainProofRecord | null;
}

export interface VerifyProofResult {
  status: ProofVerificationStatus;
  sha256Hex: string;
  expectedAnchorAddress: string;
  record: OnChainProofRecord | null;
  matches: OnChainProofRecord[];
  paginationComplete?: boolean;
  reason: string;
}

export type InspectProofTxStatus =
  | "ON_CHAIN_RECORD_VERIFIED"
  | "TX_FAILED"
  | "INVALID_PROOF_TX"
  | "NOT_FOUND";

export interface InspectProofTxResult {
  status: InspectProofTxStatus;
  txHash: string;
  record: OnChainProofRecord | null;
  reason: string;
}

export interface ParsedTxQueryParam {
  present: boolean;
  txHash: string | null;
  invalid: boolean;
}

export interface IssuerProofsResult {
  records: OnChainProofRecord[];
  paginationComplete: boolean;
  totalAvailable: number | null;
}

export interface AdvisoryAnchorFeeResult {
  estimatedFeeUqor: string | null;
  feeEstimateAvailable: boolean;
  feeDisplayText: string;
}

export interface PreBroadcastBalanceCheck {
  senderAddress: string;
  balanceUqor: string | null;
  balanceConfirmed: boolean;
  transferAmountUqor: string;
  /** `true` ONLY when `balanceConfirmed` is true and native `uqor` balance >= 1 uqor. */
  sufficient: boolean;
  balanceErrorCode: ProofRegistryErrorCode | null;
  statusMessage: string;
}

export interface RegisterPreflightStateInput {
  hasPlan: boolean;
  activeSenderAddress: string | null;
  hasSender: boolean;
  missingCapability: boolean;
  submitting: boolean;
  hashing: boolean;
  balanceLoading: boolean;
  balanceCheck: PreBroadcastBalanceCheck | null;
  feeLoading?: boolean;
  advisoryFee?: AdvisoryAnchorFeeResult | null;
}

export interface RegisterPreflightUiState {
  canBroadcast: boolean;
  balanceTone: "loading" | "error" | "insufficient" | "ok" | "idle";
  balanceBannerMessage: string | null;
  showRetryBalance: boolean;
  feeDisplayText: string;
}

export interface ProofRegistryDeps {
  getQorexNative?: () => QorexNativeProvider | undefined;
  signAndBroadcast?: (
    request: QorexSignAndBroadcastRequest,
    options?: { native?: Pick<QorexNativeProvider, "signAndBroadcast"> },
  ) => Promise<QorexSignAndBroadcastResult>;
  waitForTx?: (txHash: string) => Promise<IncludedTx>;
  getTx?: (txHash: string) => Promise<GetTxResponse>;
  searchTxs?: (
    query: Record<string, string | number>,
    opts?: { page?: number; limit?: number; orderBy?: "asc" | "desc" },
  ) => Promise<SearchTxsResponse>;
  getBalance?: (address: string, denom: string) => Promise<BalanceResponse>;
  estimateFeeUqor?: (gasLimit: number) => Promise<string>;
  pageLimit?: number;
  maxPages?: number;
}

let cachedRegistry: ReturnType<typeof qorechainRegistry> | null = null;

function getRegistry(): ReturnType<typeof qorechainRegistry> {
  if (!cachedRegistry) {
    cachedRegistry = qorechainRegistry();
  }
  return cachedRegistry;
}

export function normalizeTxHash(raw: string): string | null {
  const trimmed = raw.trim().replace(/^0x/i, "");
  if (!TX_HASH_RE.test(trimmed)) return null;
  return trimmed.toUpperCase();
}

/**
 * Strictly parses and validates a `?tx=<TX_HASH>` URL query string.
 * Rejects empty, duplicate, or non-64-hex values without throwing.
 */
export function parseTxQueryParam(search: string): ParsedTxQueryParam {
  const params = new URLSearchParams(search);
  const values = params.getAll("tx");
  if (values.length === 0) {
    return { present: false, txHash: null, invalid: false };
  }
  if (values.length !== 1) {
    return { present: true, txHash: null, invalid: true };
  }
  const normalized = normalizeTxHash(values[0]);
  if (!normalized) {
    return { present: true, txHash: null, invalid: true };
  }
  return { present: true, txHash: normalized, invalid: false };
}

/**
 * Builds a shareable `/?tx=<TX_HASH>` link anchored to the current application origin.
 */
export function buildShareableTxUrl(txHash: string, originOrUrl: string): string {
  const normalized = normalizeTxHash(txHash);
  if (!normalized) {
    throw new ProofRegistryError(
      "INVALID_INPUT",
      "Expected a 64-character hexadecimal transaction hash.",
    );
  }
  const url = new URL("/", originOrUrl);
  url.searchParams.set("tx", normalized);
  return url.toString();
}

export function toShieldState(value: unknown): QorexShieldState | "unknown" {
  if (
    value === "shielded" ||
    value === "pending" ||
    value === "downgraded" ||
    value === "classical"
  ) {
    return value;
  }
  return "unknown";
}

function classifyBroadcastError(err: unknown): ProofRegistryError {
  if (err instanceof ProofRegistryError) {
    return err;
  }
  if (isQorexIntegrationError(err, "QOREX_NOT_INSTALLED")) {
    return new ProofRegistryError(
      "NATIVE_PROVIDER_UNAVAILABLE",
      "QoreX native wallet provider is not installed.",
    );
  }
  if (isQorexIntegrationError(err, "QOREX_NOT_SUPPORTED_YET")) {
    return new ProofRegistryError(
      "CAPABILITY_UNSUPPORTED",
      "Installed QoreX version does not support signAndBroadcast.",
    );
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
    return new ProofRegistryError(
      "USER_REJECTED",
      "Transaction signing was rejected in QoreX.",
    );
  }
  if (
    code === 4902 ||
    /unsupported chain|unrecognized chain|wrong network|chain id/i.test(
      rawMessage,
    )
  ) {
    return new ProofRegistryError(
      "WRONG_NETWORK",
      `QoreX must be switched to Diana Testnet (${QORECHAIN_TESTNET_CHAIN_ID}) before signing.`,
    );
  }
  if (/insufficient funds|insufficient fee/i.test(rawMessage)) {
    return new ProofRegistryError(
      "INSUFFICIENT_BALANCE",
      "Insufficient Diana Testnet uqor balance to cover 1 uqor and transaction fees.",
    );
  }

  return new ProofRegistryError(
    "BROADCAST_FAILED",
    "QoreX could not sign or broadcast the transaction on Diana Testnet.",
  );
}

/**
 * Normalizes REST/indexer transport, timeout, HTTP, and malformed-response errors
 * into typed ProofRegistryError without leaking raw sensitive payloads.
 */
export function normalizeRestError(
  err: unknown,
  context: string,
): ProofRegistryError {
  if (err instanceof ProofRegistryError) {
    return err;
  }
  if (err instanceof QoreHttpError) {
    return new ProofRegistryError(
      "HTTP_ERROR",
      `Diana Testnet REST returned HTTP ${err.status} while ${context}.`,
    );
  }

  const name = err instanceof Error ? err.name : "";
  const message = err instanceof Error ? err.message : "";

  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    /timed?\s*out|aborted/i.test(message)
  ) {
    return new ProofRegistryError(
      "TIMEOUT",
      `Diana Testnet REST request timed out while ${context}.`,
    );
  }

  if (
    err instanceof SyntaxError ||
    /json|unexpected token|malformed/i.test(message)
  ) {
    return new ProofRegistryError(
      "MALFORMED_RESPONSE",
      `Diana Testnet REST returned a malformed response while ${context}.`,
    );
  }

  if (
    err instanceof TypeError ||
    /fetch|network|econnrefused|enotfound|econnreset|offline|dns/i.test(message)
  ) {
    return new ProofRegistryError(
      "NETWORK_UNAVAILABLE",
      `Diana Testnet REST endpoint is unavailable while ${context}.`,
    );
  }

  return new ProofRegistryError(
    "NETWORK_UNAVAILABLE",
    `Unable to reach Diana Testnet REST while ${context}.`,
  );
}

/**
 * Inspects actual on-chain tx `extension_options` for `/qorechain.pqc.v1.PQCHybridSignature`.
 * Never infers PQC status from wallet capability flags.
 */
function normalizeOptionalString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parsePqcEventAttributes(
  rawEvent: Record<string, unknown>,
): { attributes: Map<string, string>; malformed: boolean } {
  const rawAttrs = rawEvent.attributes;
  if (!Array.isArray(rawAttrs)) {
    return { attributes: new Map(), malformed: true };
  }
  const attributes = new Map<string, string>();
  for (const attr of rawAttrs) {
    if (typeof attr !== "object" || attr === null) {
      return { attributes: new Map(), malformed: true };
    }
    const attrObj = attr as Record<string, unknown>;
    const key = normalizeOptionalString(attrObj.key);
    if (!key) {
      return { attributes: new Map(), malformed: true };
    }
    if (
      attrObj.value !== undefined &&
      attrObj.value !== null &&
      typeof attrObj.value !== "string"
    ) {
      return { attributes: new Map(), malformed: true };
    }
    attributes.set(
      key,
      typeof attrObj.value === "string" ? attrObj.value.trim() : "",
    );
  }
  return { attributes, malformed: false };
}

/**
 * Inspects node-emitted `pqc_hybrid_verify` and `pqc_verify` events from `tx_response.events`.
 * Strictly independent from tx extension presence (`inspectPqcExtension`).
 */
export function inspectPqcVerifyEvent(
  txResponse: unknown,
  expectedIssuerAddress?: string | null,
): PqcChainVerificationDetails {
  const normalizedExpectedIssuer = normalizeOptionalString(expectedIssuerAddress);
  const makeResult = (
    status: PqcVerifyEventStatus,
    overrides: Partial<Omit<PqcChainVerificationDetails, "status">> = {},
  ): PqcChainVerificationDetails => ({
    status,
    rawStatus: overrides.rawStatus ?? null,
    issuerAddress: overrides.issuerAddress ?? null,
    algorithmId: overrides.algorithmId ?? null,
    policyEvent: overrides.policyEvent ?? null,
  });

  if (typeof txResponse !== "object" || txResponse === null) {
    return makeResult("unknown");
  }
  const rawEvents = (txResponse as Record<string, unknown>).events;
  if (rawEvents === undefined || rawEvents === null) {
    return makeResult("unknown");
  }
  if (!Array.isArray(rawEvents)) {
    return makeResult("malformed");
  }

  const parsedPolicies: PqcPolicyEventDetails[] = [];
  const hybridCandidates: Array<{
    malformed: boolean;
    rawStatus: string | null;
    issuerAddress: string | null;
    algorithmId: string | null;
  }> = [];

  for (const rawEv of rawEvents) {
    if (typeof rawEv !== "object" || rawEv === null) {
      return makeResult("malformed");
    }
    const evObj = rawEv as Record<string, unknown>;
    if (typeof evObj.type !== "string") {
      return makeResult("malformed");
    }
    if (evObj.type === PQC_VERIFY_EVENT_TYPE) {
      const { attributes, malformed } = parsePqcEventAttributes(evObj);
      if (!malformed) {
        parsedPolicies.push({
          status: normalizeOptionalString(attributes.get("status")),
          issuerAddress: normalizeOptionalString(attributes.get("address")),
          keyType: normalizeOptionalString(attributes.get("key_type")),
          algorithmId: normalizeOptionalString(attributes.get("algorithm_id")),
          hybridMode: normalizeOptionalString(attributes.get("hybrid_mode")),
        });
      }
    } else if (evObj.type === PQC_HYBRID_VERIFY_EVENT_TYPE) {
      const { attributes, malformed } = parsePqcEventAttributes(evObj);
      const rawStatus = normalizeOptionalString(attributes.get("status"));
      const issuerAddress = normalizeOptionalString(attributes.get("address"));
      const algorithmId = normalizeOptionalString(attributes.get("algorithm_id"));
      hybridCandidates.push({
        malformed: malformed || !rawStatus,
        rawStatus,
        issuerAddress,
        algorithmId,
      });
    }
  }

  // When expectedIssuerAddress is known, never fall back to another issuer's policy event.
  const policyEvent = normalizedExpectedIssuer
    ? (parsedPolicies.find((p) => p.issuerAddress === normalizedExpectedIssuer) ?? null)
    : (parsedPolicies[0] ?? null);

  if (hybridCandidates.length === 0) {
    return makeResult("absent", { policyEvent });
  }

  const malformedCandidate = hybridCandidates.find((c) => c.malformed);
  if (malformedCandidate) {
    return makeResult("malformed", {
      rawStatus: malformedCandidate.rawStatus,
      issuerAddress: malformedCandidate.issuerAddress,
      algorithmId: malformedCandidate.algorithmId,
      policyEvent,
    });
  }

  const failedCandidate = hybridCandidates.find((c) => c.rawStatus !== "verified");
  if (failedCandidate) {
    return makeResult("failed", {
      rawStatus: failedCandidate.rawStatus,
      issuerAddress: failedCandidate.issuerAddress,
      algorithmId: failedCandidate.algorithmId,
      policyEvent,
    });
  }

  if (normalizedExpectedIssuer) {
    const matched = hybridCandidates.find(
      (c) => c.issuerAddress === normalizedExpectedIssuer,
    );
    if (!matched) {
      const firstWithMissingAddr = hybridCandidates.find((c) => !c.issuerAddress);
      const first = hybridCandidates[0];
      return makeResult(firstWithMissingAddr ? "malformed" : "wrong_issuer", {
        rawStatus: first.rawStatus,
        issuerAddress: first.issuerAddress,
        algorithmId: first.algorithmId,
        policyEvent,
      });
    }
    return makeResult("verified", {
      rawStatus: "verified",
      issuerAddress: matched.issuerAddress,
      algorithmId: matched.algorithmId,
      policyEvent,
    });
  }

  const verified = hybridCandidates[0];
  return makeResult("verified", {
    rawStatus: "verified",
    issuerAddress: verified.issuerAddress,
    algorithmId: verified.algorithmId,
    policyEvent,
  });
}

export function inspectPqcExtension(rawTx: unknown): PqcEvidenceStatus {
  if (typeof rawTx !== "object" || rawTx === null) return "unknown";
  const txObj = rawTx as Record<string, unknown>;
  const body = txObj.body;
  if (typeof body !== "object" || body === null) return "unknown";
  const bodyObj = body as Record<string, unknown>;
  const ext = bodyObj.extension_options;
  if (!Array.isArray(ext)) return "unknown";

  const hasHybrid = ext.some((item) => {
    if (typeof item !== "object" || item === null) return false;
    const rec = item as Record<string, unknown>;
    const typeUrl = rec["@type"] ?? rec.type_url ?? rec.typeUrl;
    const sig = rec.pqc_signature ?? rec.pqcSignature;
    return (
      typeUrl === PQC_HYBRID_EXTENSION_TYPE &&
      typeof sig === "string" &&
      sig.length > 0
    );
  });

  return hasHybrid ? "present" : "absent";
}

interface ParsedMsgSend {
  fromAddress: string | null;
  toAddress: string | null;
  amountUqor: string | null;
}

function extractMsgSend(rawTx: unknown): ParsedMsgSend | null {
  if (typeof rawTx !== "object" || rawTx === null) return null;
  const body = (rawTx as Record<string, unknown>).body;
  if (typeof body !== "object" || body === null) return null;
  const messages = (body as Record<string, unknown>).messages;
  if (!Array.isArray(messages)) return null;

  for (const item of messages) {
    if (typeof item !== "object" || item === null) continue;
    const msgObj = item as Record<string, unknown>;
    const typeUrl = msgObj["@type"] ?? msgObj.typeUrl ?? msgObj.type_url;
    if (typeUrl !== MSG_SEND_TYPE_URL) continue;

    const fromAddress =
      typeof msgObj.from_address === "string"
        ? msgObj.from_address
        : typeof msgObj.fromAddress === "string"
          ? msgObj.fromAddress
          : null;
    const toAddress =
      typeof msgObj.to_address === "string"
        ? msgObj.to_address
        : typeof msgObj.toAddress === "string"
          ? msgObj.toAddress
          : null;

    let amountUqor: string | null = null;
    if (Array.isArray(msgObj.amount)) {
      const coin = msgObj.amount.find(
        (c): c is Record<string, unknown> =>
          typeof c === "object" &&
          c !== null &&
          (c as Record<string, unknown>).denom === ANCHOR_DENOM,
      );
      if (coin && typeof coin.amount === "string") {
        amountUqor = coin.amount;
      }
    }

    return { fromAddress, toAddress, amountUqor };
  }
  return null;
}

function extractMemo(rawTx: unknown): string | null {
  if (typeof rawTx !== "object" || rawTx === null) return null;
  const body = (rawTx as Record<string, unknown>).body;
  if (typeof body !== "object" || body === null) return null;
  const memo = (body as Record<string, unknown>).memo;
  return typeof memo === "string" ? memo : null;
}

function parseNonNegativeHeight(raw: unknown): number | null {
  if (raw === undefined || raw === null) return 0;
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "") return 0;
    if (!INTEGER_STR_RE.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function parsePositiveAmount(amount: string | null): boolean {
  if (!amount || !INTEGER_STR_RE.test(amount)) return false;
  return BigInt(amount) >= 1n;
}

/**
 * Inspects a single on-chain transaction + response pair against expected QoreProof requirements.
 */
export function evaluateOnChainProofTx(params: {
  rawTx: unknown;
  txResponse: GetTxResponse["tx_response"];
  expectedSha256Hex?: string;
}): {
  status: Exclude<
    ProofVerificationStatus,
    "PENDING_CONFIRMATION" | "NOT_FOUND" | "INCOMPLETE"
  >;
  record: OnChainProofRecord | null;
  reason: string;
} {
  const { rawTx, txResponse, expectedSha256Hex } = params;
  if (!txResponse || typeof txResponse.txhash !== "string") {
    return {
      status: "INVALID_PROOF_TX",
      record: null,
      reason: "Transaction response metadata is missing.",
    };
  }

  if (txResponse.code !== 0) {
    return {
      status: "TX_FAILED",
      record: null,
      reason: `On-chain transaction failed with ABCI code ${txResponse.code}.`,
    };
  }

  const rawMemo = extractMemo(rawTx);
  const parsedMemo = parseProofMemo(rawMemo);
  if (!parsedMemo) {
    return {
      status: "INVALID_PROOF_TX",
      record: null,
      reason: "Transaction memo does not contain valid QoreProof v1 metadata.",
    };
  }

  const send = extractMsgSend(rawTx);
  const expectedAnchorForMemo = deriveProofAnchorAddress(parsedMemo.h);
  if (
    !send ||
    send.toAddress !== expectedAnchorForMemo ||
    !parsePositiveAmount(send.amountUqor)
  ) {
    return {
      status: "INVALID_PROOF_TX",
      record: null,
      reason:
        "Transaction does not contain a matching MsgSend (uqor >= 1) to the hash-derived anchor address.",
    };
  }

  const parsedHeight = parseNonNegativeHeight(txResponse.height);
  if (parsedHeight === null) {
    return {
      status: "INVALID_PROOF_TX",
      record: null,
      reason: "Transaction height metadata is invalid.",
    };
  }

  const record: OnChainProofRecord = {
    txHash: txResponse.txhash.trim(),
    height: parsedHeight,
    timestamp:
      typeof txResponse.timestamp === "string" ? txResponse.timestamp : null,
    code: txResponse.code,
    issuerAddress: send.fromAddress,
    recipientAddress: send.toAddress,
    amountUqor: send.amountUqor,
    gasUsed:
      typeof txResponse.gas_used === "string" ? txResponse.gas_used : null,
    gasWanted:
      typeof txResponse.gas_wanted === "string" ? txResponse.gas_wanted : null,
    memo: parsedMemo,
    pqcEvidenceStatus: inspectPqcExtension(rawTx),
    pqcVerifyEvent: inspectPqcVerifyEvent(txResponse, send.fromAddress),
  };

  if (expectedSha256Hex !== undefined) {
    const expectedAnchor = deriveProofAnchorAddress(expectedSha256Hex);
    if (
      parsedMemo.h !== expectedSha256Hex ||
      send.toAddress !== expectedAnchor
    ) {
      return {
        status: "HASH_MISMATCH",
        record,
        reason:
          "On-chain proof hash does not match the locally computed SHA-256 hash of this document.",
      };
    }
  }

  return {
    status: "VERIFIED",
    record,
    reason: "On-chain proof hash and anchor transaction confirmed on Diana Testnet.",
  };
}

function parseNonNegativeTotal(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      throw new ProofRegistryError(
        "MALFORMED_RESPONSE",
        "Diana Testnet search returned an invalid pagination total.",
      );
    }
    return raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "") return null;
    if (!INTEGER_STR_RE.test(trimmed)) {
      throw new ProofRegistryError(
        "MALFORMED_RESPONSE",
        "Diana Testnet search returned an invalid pagination total.",
      );
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) {
      throw new ProofRegistryError(
        "MALFORMED_RESPONSE",
        "Diana Testnet search pagination total exceeds safe integer bounds.",
      );
    }
    return parsed;
  }
  throw new ProofRegistryError(
    "MALFORMED_RESPONSE",
    "Diana Testnet search returned an unexpected total field.",
  );
}

function validateSearchPageResponse(res: unknown): {
  txs: unknown[];
  txResponses: NonNullable<GetTxResponse["tx_response"]>[];
  total: number | null;
  hasNextKey: boolean;
} {
  if (typeof res !== "object" || res === null || Array.isArray(res)) {
    throw new ProofRegistryError(
      "MALFORMED_RESPONSE",
      "Diana Testnet tx search returned a non-object response.",
    );
  }
  const obj = res as SearchTxsResponse;
  if (obj.txs !== undefined && !Array.isArray(obj.txs)) {
    throw new ProofRegistryError(
      "MALFORMED_RESPONSE",
      "Diana Testnet tx search returned a malformed txs field.",
    );
  }
  if (obj.tx_responses !== undefined && !Array.isArray(obj.tx_responses)) {
    throw new ProofRegistryError(
      "MALFORMED_RESPONSE",
      "Diana Testnet tx search returned a malformed tx_responses field.",
    );
  }

  const txs = obj.txs ?? [];
  const rawResponses = obj.tx_responses ?? [];
  if (txs.length !== rawResponses.length) {
    throw new ProofRegistryError(
      "MALFORMED_RESPONSE",
      "Diana Testnet tx search returned mismatched txs and tx_responses counts.",
    );
  }

  const txResponses: NonNullable<GetTxResponse["tx_response"]>[] = [];
  for (const r of rawResponses) {
    if (!r || typeof r.txhash !== "string") {
      throw new ProofRegistryError(
        "MALFORMED_RESPONSE",
        "Diana Testnet tx search returned an entry without txhash.",
      );
    }
    const trimmedHash = r.txhash.trim();
    if (!TX_HASH_RE.test(trimmedHash)) {
      throw new ProofRegistryError(
        "MALFORMED_RESPONSE",
        "Diana Testnet tx search returned an entry with an invalid txhash.",
      );
    }
    txResponses.push({ ...r, txhash: trimmedHash });
  }

  const topTotal =
    typeof obj.total === "string" ? obj.total.trim() : obj.total;
  const rawTotal =
    topTotal !== undefined && topTotal !== null && topTotal !== ""
      ? topTotal
      : obj.pagination?.total;
  const total = parseNonNegativeTotal(rawTotal);
  const nextKey = obj.pagination?.next_key;
  const hasNextKey = typeof nextKey === "string" && nextKey.trim().length > 0;

  return { txs, txResponses, total, hasNextKey };
}

interface PaginatedTxEntry {
  rawTx: unknown;
  txResponse: NonNullable<GetTxResponse["tx_response"]>;
}

function resolvePositiveSafeInt(
  value: number | undefined,
  fallback: number,
  maxAllowed: number,
  label: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0 || value > maxAllowed) {
    throw new ProofRegistryError(
      "INVALID_INPUT",
      `${label} must be a safe integer between 1 and ${maxAllowed}.`,
    );
  }
  return value;
}

/**
 * Fetches all pages from Diana Testnet `/cosmos/tx/v1beta1/txs` using `page` + `limit`
 * (verified against live Diana Testnet where `pagination` is null and `total` reports total count).
 * Locks `expectedTotal` on the first valid page reporting a total, enforces hard upper caps,
 * deduplicates by `trim().toUpperCase()` `txhash`, and marks contradictory/capped scans incomplete.
 */
async function fetchAllSearchPages(params: {
  query: Record<string, string | number>;
  orderBy: "asc" | "desc";
  client?: QoreChainClient;
  deps?: ProofRegistryDeps;
}): Promise<{
  entries: PaginatedTxEntry[];
  paginationComplete: boolean;
  totalAvailable: number | null;
}> {
  const { query, orderBy, client, deps } = params;
  const pageLimit = resolvePositiveSafeInt(
    deps?.pageLimit,
    SEARCH_PAGE_LIMIT,
    MAX_SEARCH_PAGE_LIMIT,
    "pageLimit",
  );
  const maxPages = resolvePositiveSafeInt(
    deps?.maxPages,
    MAX_SEARCH_PAGES,
    MAX_SEARCH_PAGES,
    "maxPages",
  );

  const runSearch =
    deps?.searchTxs ??
    (client
      ? (
          q: Record<string, string | number>,
          opts?: { page?: number; limit?: number; orderBy?: "asc" | "desc" },
        ) => searchTxs(client.rest, q, opts)
      : undefined);

  if (!runSearch) {
    throw new ProofRegistryError(
      "INVALID_INPUT",
      "A QoreChain client or tx search fetcher is required.",
    );
  }

  const seenHashes = new Set<string>();
  const entries: PaginatedTxEntry[] = [];
  let expectedTotal: number | null = null;
  let paginationComplete = false;

  for (let page = 1; page <= maxPages; page++) {
    let rawRes: SearchTxsResponse;
    try {
      rawRes = await runSearch(query, {
        page,
        limit: pageLimit,
        orderBy,
      });
    } catch (err) {
      throw normalizeRestError(err, "searching transactions");
    }

    const parsed = validateSearchPageResponse(rawRes);
    const pageCount = parsed.txResponses.length;

    if (parsed.total !== null) {
      if (expectedTotal === null) {
        expectedTotal = parsed.total;
      } else if (parsed.total !== expectedTotal) {
        paginationComplete = false;
        break;
      }
    }

    for (let i = 0; i < pageCount; i++) {
      const resp = parsed.txResponses[i];
      const normalized = resp.txhash.trim().toUpperCase();
      if (seenHashes.has(normalized)) continue;
      seenHashes.add(normalized);
      entries.push({
        rawTx: parsed.txs[i],
        txResponse: { ...resp, txhash: normalized },
      });
    }

    if (expectedTotal !== null) {
      if (expectedTotal === 0) {
        // Contradiction if total=0 yet non-empty results were returned.
        paginationComplete = pageCount === 0;
        break;
      }
      const seenUpToPage = (page - 1) * pageLimit + pageCount;
      if (pageCount < pageLimit && seenUpToPage < expectedTotal) {
        paginationComplete = false;
        break;
      }
      if (page * pageLimit >= expectedTotal) {
        paginationComplete = true;
        break;
      }
    } else {
      if (parsed.hasNextKey) {
        // SDK searchTxs uses `page` rather than cursor `pagination.key`, so cursor continuation is unsupported.
        paginationComplete = false;
        break;
      }
      if (pageCount < pageLimit) {
        paginationComplete = true;
        break;
      }
    }
  }

  return { entries, paginationComplete, totalAvailable: expectedTotal };
}

/**
 * Builds the exact transparent pre-broadcast plan for user review before opening QoreX.
 */
export function buildProofAnchorPlan(params: {
  senderAddress: string;
  sha256Hex: string;
  fileSize: number;
  timestampSec: number;
  fileName?: string;
  includeFileName?: boolean;
}): ProofAnchorPlan {
  const {
    senderAddress,
    sha256Hex,
    fileSize,
    timestampSec,
    fileName,
    includeFileName = false,
  } = params;

  if (!isValidBech32(senderAddress, "qor")) {
    throw new ProofRegistryError(
      "INVALID_INPUT",
      "A valid qor1 sender address is required.",
    );
  }
  if (!isValidSha256Hex(sha256Hex)) {
    throw new ProofRegistryError(
      "INVALID_INPUT",
      "A valid 64-character SHA-256 hex digest is required.",
    );
  }

  const anchorAddress = deriveProofAnchorAddress(sha256Hex);
  const { memo, payload, byteLength, fileNameTruncated } = encodeProofMemo({
    sha256Hex,
    fileSize,
    timestampSec,
    fileName,
    includeFileName,
  });

  return {
    chainId: QORECHAIN_TESTNET_CHAIN_ID,
    senderAddress,
    anchorAddress,
    amount: { denom: ANCHOR_DENOM, amount: ANCHOR_AMOUNT_UQOR },
    gasLimit: DEFAULT_PROOF_GAS_LIMIT,
    memo,
    memoByteLength: byteLength,
    fileNameTruncated,
    payload,
  };
}

/**
 * Validates native lane readiness independently from EVM availability or EVM chain ID.
 * Native chain enforcement is handled on the `qorechain-diana` Cosmos native lane.
 */
export function validateNativeAnchorReadiness(
  connection: QorexConnectionSnapshot | null,
  nativeProvider: QorexNativeProvider | undefined,
): void {
  if (!connection || !connection.qorAddress || connection.nativeAccountStatus !== "connected") {
    throw new ProofRegistryError(
      "WALLET_NOT_CONNECTED",
      "Connect QoreX native account on Diana Testnet before registering a proof.",
    );
  }
  if (
    (connection.nativeChainRequested as string | null) !== QORECHAIN_TESTNET_CHAIN_ID
  ) {
    throw new ProofRegistryError(
      "WRONG_NETWORK",
      `QoreX native connection requested ${connection.nativeChainRequested ?? "none"}, expected ${QORECHAIN_TESTNET_CHAIN_ID}.`,
    );
  }
  if (!nativeProvider) {
    throw new ProofRegistryError(
      "NATIVE_PROVIDER_UNAVAILABLE",
      "QoreX native provider is unavailable in this browser.",
    );
  }
  if (!hasCapability(nativeProvider, "signAndBroadcast")) {
    throw new ProofRegistryError(
      "CAPABILITY_UNSUPPORTED",
      "Installed QoreX wallet does not declare signAndBroadcast capability.",
    );
  }
}

/**
 * Fetches an advisory-only fee estimate with a bounded timeout.
 * Independent from native balance verification; never throws and never invents a fallback fee.
 */
export async function fetchAdvisoryAnchorFee(params?: {
  gasLimit?: number;
  timeoutMs?: number;
  client?: QoreChainClient;
  deps?: ProofRegistryDeps;
}): Promise<AdvisoryAnchorFeeResult> {
  const gasLimit =
    typeof params?.gasLimit === "number" &&
    Number.isSafeInteger(params.gasLimit) &&
    params.gasLimit > 0
      ? params.gasLimit
      : DEFAULT_PROOF_GAS_LIMIT;
  const timeoutMs =
    typeof params?.timeoutMs === "number" &&
    Number.isFinite(params.timeoutMs) &&
    params.timeoutMs > 0
      ? params.timeoutMs
      : ADVISORY_FEE_TIMEOUT_MS;

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const feeLookupPromise = (async (): Promise<unknown> => {
      if (params?.deps?.estimateFeeUqor) {
        return params.deps.estimateFeeUqor(gasLimit);
      }
      if (!params?.client?.network?.endpoints?.rest) {
        return undefined;
      }
      const gasPriceUqor = await recommendedGasPriceUqor({
        rest: params.client.network.endpoints.rest,
      });
      const stdFee = calculateFee(gasLimit, `${gasPriceUqor}uqor`);
      return stdFee?.amount?.[0]?.amount;
    })().catch(() => undefined);

    const timeoutPromise = new Promise<undefined>((resolve) => {
      timeoutId = setTimeout(() => {
        resolve(undefined);
      }, timeoutMs);
    });

    const rawFee = await Promise.race([feeLookupPromise, timeoutPromise]);
    if (typeof rawFee === "string" && INTEGER_STR_RE.test(rawFee.trim())) {
      const normalized = rawFee.trim();
      return {
        estimatedFeeUqor: normalized,
        feeEstimateAvailable: true,
        feeDisplayText: `~${normalized} uqor (advisory estimate — QoreX determines final fee)`,
      };
    }
  } catch {
    // Unavailable or malformed fee estimation must never block or delay balance confirmation.
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }

  return {
    estimatedFeeUqor: null,
    feeEstimateAvailable: false,
    feeDisplayText: UNKNOWN_FEE_DISPLAY_TEXT,
  };
}

function parseConfirmedUqorBalance(res: unknown): string {
  if (typeof res !== "object" || res === null || Array.isArray(res)) {
    throw new ProofRegistryError(
      "MALFORMED_RESPONSE",
      "Diana Testnet balance lookup returned an invalid response. Please retry.",
    );
  }
  const balanceObj = (res as { balance?: unknown }).balance;
  if (
    typeof balanceObj !== "object" ||
    balanceObj === null ||
    Array.isArray(balanceObj)
  ) {
    throw new ProofRegistryError(
      "MALFORMED_RESPONSE",
      "Diana Testnet balance lookup omitted the uqor balance object. Please retry.",
    );
  }
  const { denom, amount } = balanceObj as { denom?: unknown; amount?: unknown };
  if (denom !== ANCHOR_DENOM || typeof amount !== "string") {
    throw new ProofRegistryError(
      "MALFORMED_RESPONSE",
      "Diana Testnet balance lookup returned an unexpected denom or amount. Please retry.",
    );
  }
  const trimmed = amount.trim();
  if (!INTEGER_STR_RE.test(trimmed)) {
    throw new ProofRegistryError(
      "MALFORMED_RESPONSE",
      "Diana Testnet balance lookup returned a non-integer uqor amount. Please retry.",
    );
  }
  return trimmed;
}

/**
 * Verifies the sender's native Diana Testnet `uqor` balance (`>= 1 uqor` required).
 * Completely independent from optional fee estimation: never starts or awaits fee endpoints.
 */
export async function checkPreBroadcastBalance(params: {
  senderAddress: string;
  client?: QoreChainClient;
  deps?: ProofRegistryDeps;
  /** Fee estimation is permanently decoupled from balance verification and always skipped here. */
  includeFeeEstimate?: false;
}): Promise<PreBroadcastBalanceCheck> {
  const { senderAddress, client, deps } = params;

  if (!isValidBech32(senderAddress, "qor")) {
    return {
      senderAddress,
      balanceUqor: null,
      balanceConfirmed: false,
      transferAmountUqor: ANCHOR_AMOUNT_UQOR,
      sufficient: false,
      balanceErrorCode: "INVALID_INPUT",
      statusMessage: "A valid qor1 sender address is required to check balance.",
    };
  }

  const fetchBalance =
    deps?.getBalance ??
    (client
      ? (address: string, denom: string) => client.rest.getBalance(address, denom)
      : undefined);

  if (!fetchBalance) {
    return {
      senderAddress,
      balanceUqor: null,
      balanceConfirmed: false,
      transferAmountUqor: ANCHOR_AMOUNT_UQOR,
      sufficient: false,
      balanceErrorCode: "INVALID_INPUT",
      statusMessage: "A QoreChain client or balance fetcher is required.",
    };
  }

  try {
    const rawBalance = await fetchBalance(senderAddress, ANCHOR_DENOM);
    const parsedAmount = parseConfirmedUqorBalance(rawBalance);
    const sufficient = BigInt(parsedAmount) >= ANCHOR_AMOUNT_BIGINT;
    if (!sufficient) {
      return {
        senderAddress,
        balanceUqor: parsedAmount,
        balanceConfirmed: true,
        transferAmountUqor: ANCHOR_AMOUNT_UQOR,
        sufficient: false,
        balanceErrorCode: "INSUFFICIENT_BALANCE",
        statusMessage: `Confirmed balance (${parsedAmount} uqor) is below the required 1 uqor anchor transfer.`,
      };
    }
    return {
      senderAddress,
      balanceUqor: parsedAmount,
      balanceConfirmed: true,
      transferAmountUqor: ANCHOR_AMOUNT_UQOR,
      sufficient: true,
      balanceErrorCode: null,
      statusMessage: `Confirmed native balance: ${parsedAmount} uqor (>= 1 uqor required for anchor transfer).`,
    };
  } catch (err) {
    const normalized = normalizeRestError(err, "checking native uqor balance");
    return {
      senderAddress,
      balanceUqor: null,
      balanceConfirmed: false,
      transferAmountUqor: ANCHOR_AMOUNT_UQOR,
      sufficient: false,
      balanceErrorCode: normalized.code,
      statusMessage: `${normalized.message} Retry balance check before signing.`,
    };
  }
}

/**
 * Derives Register button readiness, balance banner state, and advisory fee label.
 * Enforces active sender matching to prevent reusing stale balance from another account,
 * and keeps native readiness independent from EVM status or advisory fee availability.
 */
export function deriveRegisterPreflightState(
  input: RegisterPreflightStateInput,
): RegisterPreflightUiState {
  const {
    hasPlan,
    activeSenderAddress,
    hasSender,
    missingCapability,
    submitting,
    hashing,
    balanceLoading,
    balanceCheck,
    feeLoading = false,
    advisoryFee = null,
  } = input;

  const hasActiveSender = hasSender && Boolean(activeSenderAddress);
  const balanceMatchesSender =
    Boolean(activeSenderAddress) &&
    balanceCheck !== null &&
    balanceCheck.senderAddress === activeSenderAddress;
  const matchingBalanceCheck = balanceMatchesSender ? balanceCheck : null;

  const canBroadcast =
    hasPlan &&
    hasActiveSender &&
    !missingCapability &&
    !submitting &&
    !hashing &&
    !balanceLoading &&
    Boolean(matchingBalanceCheck?.balanceConfirmed) &&
    Boolean(matchingBalanceCheck?.sufficient);

  const feeDisplayText = feeLoading
    ? "Checking advisory fee estimate… (Exact fee unknown — QoreX will determine the final fee.)"
    : (advisoryFee?.feeDisplayText ?? UNKNOWN_FEE_DISPLAY_TEXT);

  if (!hasActiveSender) {
    return {
      canBroadcast: false,
      balanceTone: "idle",
      balanceBannerMessage: null,
      showRetryBalance: false,
      feeDisplayText,
    };
  }

  if (balanceLoading) {
    return {
      canBroadcast: false,
      balanceTone: "loading",
      balanceBannerMessage: "Checking Diana Testnet native uqor balance…",
      showRetryBalance: false,
      feeDisplayText,
    };
  }

  if (!matchingBalanceCheck || !matchingBalanceCheck.balanceConfirmed) {
    return {
      canBroadcast: false,
      balanceTone: "error",
      balanceBannerMessage:
        matchingBalanceCheck?.statusMessage ??
        "Unable to confirm your Diana Testnet uqor balance for the active account. Retry before signing.",
      showRetryBalance: true,
      feeDisplayText,
    };
  }

  if (!matchingBalanceCheck.sufficient) {
    return {
      canBroadcast: false,
      balanceTone: "insufficient",
      balanceBannerMessage: matchingBalanceCheck.statusMessage,
      showRetryBalance: true,
      feeDisplayText,
    };
  }

  return {
    canBroadcast,
    balanceTone: "ok",
    balanceBannerMessage: matchingBalanceCheck.statusMessage,
    showRetryBalance: false,
    feeDisplayText,
  };
}

/**
 * Anchors a locally hashed document on Diana Testnet via QoreX `signAndBroadcast`
 * and verifies actual transaction inclusion before returning `VERIFIED`.
 */
export async function anchorDocumentProof(params: {
  connection: QorexConnectionSnapshot | null;
  plan: ProofAnchorPlan;
  client?: QoreChainClient;
  deps?: ProofRegistryDeps;
}): Promise<AnchorProofResult> {
  const { connection, plan, client, deps } = params;
  const nativeProvider = (deps?.getQorexNative ?? getQorexNative)();
  validateNativeAnchorReadiness(connection, nativeProvider);

  if (!connection?.qorAddress || plan.senderAddress !== connection.qorAddress) {
    throw new ProofRegistryError(
      "INVALID_INPUT",
      "Plan sender address does not match the active QoreX native account.",
    );
  }
  if (plan.chainId !== QORECHAIN_TESTNET_CHAIN_ID) {
    throw new ProofRegistryError(
      "WRONG_NETWORK",
      `Anchor plan targets ${plan.chainId}, expected ${QORECHAIN_TESTNET_CHAIN_ID}.`,
    );
  }

  const liveBalanceCheck = await checkPreBroadcastBalance({
    senderAddress: plan.senderAddress,
    includeFeeEstimate: false,
    client,
    deps,
  });
  if (!liveBalanceCheck.balanceConfirmed) {
    throw new ProofRegistryError(
      liveBalanceCheck.balanceErrorCode ?? "BALANCE_UNAVAILABLE",
      liveBalanceCheck.statusMessage,
    );
  }
  if (!liveBalanceCheck.sufficient) {
    throw new ProofRegistryError(
      "INSUFFICIENT_BALANCE",
      liveBalanceCheck.statusMessage,
    );
  }

  const sendEncodeObj = msg.bank.send({
    fromAddress: plan.senderAddress,
    toAddress: plan.anchorAddress,
    amount: [plan.amount],
  });
  const encodedBytes = getRegistry().encode(sendEncodeObj);

  const broadcastFn = deps?.signAndBroadcast ?? qorexSignAndBroadcast;
  let broadcastResult: QorexSignAndBroadcastResult;
  try {
    broadcastResult = await broadcastFn(
      {
        chainId: plan.chainId,
        messages: [
          {
            typeUrl: sendEncodeObj.typeUrl,
            value: encodedBytes,
          },
        ],
        memo: plan.memo,
        gasLimit: plan.gasLimit,
      },
      { native: nativeProvider },
    );
  } catch (err) {
    throw classifyBroadcastError(err);
  }

  if (broadcastResult.code !== 0) {
    throw new ProofRegistryError(
      "BROADCAST_FAILED",
      `Transaction rejected on-chain with code ${broadcastResult.code}.`,
    );
  }

  const normalizedHash = normalizeTxHash(broadcastResult.txHash);
  if (!normalizedHash) {
    throw new ProofRegistryError(
      "BROADCAST_FAILED",
      "QoreX did not return a valid transaction hash.",
    );
  }

  const shieldState = toShieldState(broadcastResult.shield);

  // Verify actual on-chain inclusion; never treat wallet response alone as VERIFIED.
  try {
    let rawResponse: GetTxResponse | null = null;
    if (deps?.waitForTx) {
      const included = await deps.waitForTx(normalizedHash);
      rawResponse = included.raw;
    } else if (client) {
      const included = await waitForTx(client.rest, normalizedHash, {
        timeoutMs: 60_000,
        pollIntervalMs: 2_000,
      });
      rawResponse = included.raw;
    }

    if (rawResponse) {
      const evaluation = evaluateOnChainProofTx({
        rawTx: rawResponse.tx,
        txResponse: rawResponse.tx_response,
        expectedSha256Hex: plan.payload.h,
      });
      if (evaluation.status === "VERIFIED" && evaluation.record) {
        return {
          txHash: normalizedHash,
          walletCode: broadcastResult.code,
          shieldState,
          verificationStatus: "VERIFIED",
          plan,
          verifiedRecord: evaluation.record,
        };
      }
      if (evaluation.status === "TX_FAILED") {
        throw new ProofRegistryError("BROADCAST_FAILED", evaluation.reason);
      }
    }
  } catch (err) {
    if (err instanceof ProofRegistryError) {
      throw err;
    }
    if (
      err instanceof QoreTxError ||
      (err instanceof Error && err.name === "QoreTxError")
    ) {
      const abciCode = (err as { code?: unknown }).code;
      const codeLabel =
        typeof abciCode === "number" ? String(abciCode) : "unknown";
      throw new ProofRegistryError(
        "BROADCAST_FAILED",
        `On-chain transaction failed with ABCI code ${codeLabel}.`,
      );
    }
    // Inclusion polling timed out or REST temporarily unavailable; report pending honestly.
  }

  return {
    txHash: normalizedHash,
    walletCode: broadcastResult.code,
    shieldState,
    verificationStatus: "PENDING_CONFIRMATION",
    plan,
    verifiedRecord: null,
  };
}

async function fetchRawTxByNormalizedHash(params: {
  normalizedHash: string;
  client?: QoreChainClient;
  deps?: ProofRegistryDeps;
}): Promise<{ found: true; res: GetTxResponse } | { found: false; reason: string }> {
  const { normalizedHash, client, deps } = params;
  const fetchTx =
    deps?.getTx ??
    (client ? (h: string) => getTx(client.rest, h) : undefined);
  if (!fetchTx) {
    throw new ProofRegistryError(
      "INVALID_INPUT",
      "A QoreChain client or transaction fetcher is required.",
    );
  }

  let res: GetTxResponse;
  try {
    res = await fetchTx(normalizedHash);
  } catch (err) {
    if (
      err instanceof QoreHttpError &&
      (err.status === 404 ||
        (err.status === 400 &&
          typeof err.body === "string" &&
          /tx\s*(\([^)]+\)\s*)?not\s*found/i.test(err.body)))
    ) {
      return {
        found: false,
        reason: "Transaction hash was not found on Diana Testnet.",
      };
    }
    throw normalizeRestError(err, "fetching transaction by hash");
  }

  if (typeof res !== "object" || res === null || Array.isArray(res)) {
    throw new ProofRegistryError(
      "MALFORMED_RESPONSE",
      "Diana Testnet REST returned a malformed transaction payload.",
    );
  }

  if (!res.tx_response) {
    return {
      found: false,
      reason: "Transaction hash has not been included on Diana Testnet yet.",
    };
  }

  return { found: true, res };
}

/**
 * Inspects a Diana Testnet proof transaction by hash alone (read-only, without
 * wallet connection or local document upload). Returns `ON_CHAIN_RECORD_VERIFIED`
 * when chain tx, memo v1, and derived anchor payment are valid, kept distinct
 * from document integrity verification (`VERIFIED`).
 */
export async function inspectProofTxByHash(params: {
  txHash: string;
  client?: QoreChainClient;
  deps?: ProofRegistryDeps;
}): Promise<InspectProofTxResult> {
  const { txHash, client, deps } = params;
  const normalizedHash = normalizeTxHash(txHash);
  if (!normalizedHash) {
    throw new ProofRegistryError(
      "INVALID_INPUT",
      "Expected a 64-character hexadecimal transaction hash.",
    );
  }

  const fetched = await fetchRawTxByNormalizedHash({
    normalizedHash,
    client,
    deps,
  });
  if (!fetched.found) {
    return {
      status: "NOT_FOUND",
      txHash: normalizedHash,
      record: null,
      reason: fetched.reason,
    };
  }

  const evaluation = evaluateOnChainProofTx({
    rawTx: fetched.res.tx,
    txResponse: fetched.res.tx_response,
  });

  if (evaluation.status === "VERIFIED") {
    return {
      status: "ON_CHAIN_RECORD_VERIFIED",
      txHash: normalizedHash,
      record: evaluation.record,
      reason:
        "On-chain transaction, QoreProof v1 memo, and derived anchor payment are valid on Diana Testnet. Upload the local document to confirm its SHA-256 hash matches.",
    };
  }

  return {
    status:
      evaluation.status === "TX_FAILED" ? "TX_FAILED" : "INVALID_PROOF_TX",
    txHash: normalizedHash,
    record: evaluation.record,
    reason: evaluation.reason,
  };
}

/**
 * Independently verifies a document's SHA-256 hash against a specific transaction hash.
 */
export async function verifyProofByTxHash(params: {
  sha256Hex: string;
  txHash: string;
  client?: QoreChainClient;
  deps?: ProofRegistryDeps;
}): Promise<VerifyProofResult> {
  const { sha256Hex, txHash, client, deps } = params;
  if (!isValidSha256Hex(sha256Hex)) {
    throw new ProofRegistryError(
      "INVALID_INPUT",
      "Expected a valid 64-character SHA-256 hash.",
    );
  }
  const normalizedHash = normalizeTxHash(txHash);
  if (!normalizedHash) {
    throw new ProofRegistryError(
      "INVALID_INPUT",
      "Expected a 64-character hexadecimal transaction hash.",
    );
  }

  const expectedAnchorAddress = deriveProofAnchorAddress(sha256Hex);
  const fetched = await fetchRawTxByNormalizedHash({
    normalizedHash,
    client,
    deps,
  });
  if (!fetched.found) {
    return {
      status: "NOT_FOUND",
      sha256Hex,
      expectedAnchorAddress,
      record: null,
      matches: [],
      reason: fetched.reason,
    };
  }

  const evaluation = evaluateOnChainProofTx({
    rawTx: fetched.res.tx,
    txResponse: fetched.res.tx_response,
    expectedSha256Hex: sha256Hex,
  });

  return {
    status: evaluation.status,
    sha256Hex,
    expectedAnchorAddress,
    record: evaluation.record,
    matches:
      evaluation.status === "VERIFIED" && evaluation.record
        ? [evaluation.record]
        : [],
    reason: evaluation.reason,
  };
}

function compareProofRecordsEarliestFirst(
  a: OnChainProofRecord,
  b: OnChainProofRecord,
): number {
  if (a.height !== b.height) return a.height - b.height;
  return a.txHash.toUpperCase().localeCompare(b.txHash.toUpperCase());
}

function compareProofRecordsNewestFirst(
  a: OnChainProofRecord,
  b: OnChainProofRecord,
): number {
  if (a.height !== b.height) return b.height - a.height;
  return a.txHash.toUpperCase().localeCompare(b.txHash.toUpperCase());
}

/**
 * Independently verifies a document by querying all pages of Diana Testnet's indexed
 * `transfer.recipient` for its deterministic hash-derived anchor address.
 * Never reports `NOT_FOUND` if pagination is incomplete.
 */
export async function verifyProofByDocument(params: {
  sha256Hex: string;
  client?: QoreChainClient;
  deps?: ProofRegistryDeps;
}): Promise<VerifyProofResult> {
  const { sha256Hex, client, deps } = params;
  if (!isValidSha256Hex(sha256Hex)) {
    throw new ProofRegistryError(
      "INVALID_INPUT",
      "Expected a valid 64-character SHA-256 hash.",
    );
  }

  const expectedAnchorAddress = deriveProofAnchorAddress(sha256Hex);
  const { entries, paginationComplete } = await fetchAllSearchPages({
    query: { "transfer.recipient": expectedAnchorAddress },
    orderBy: "asc",
    client,
    deps,
  });

  const dedupedMatches = new Map<string, OnChainProofRecord>();
  for (const entry of entries) {
    const evaluation = evaluateOnChainProofTx({
      rawTx: entry.rawTx,
      txResponse: entry.txResponse,
      expectedSha256Hex: sha256Hex,
    });
    if (evaluation.status === "VERIFIED" && evaluation.record) {
      const key = evaluation.record.txHash.toUpperCase();
      if (!dedupedMatches.has(key)) {
        dedupedMatches.set(key, evaluation.record);
      }
    }
  }

  const verifiedMatches = [...dedupedMatches.values()].sort(
    compareProofRecordsEarliestFirst,
  );

  if (verifiedMatches.length > 0) {
    return {
      status: "VERIFIED",
      sha256Hex,
      expectedAnchorAddress,
      record: verifiedMatches[0],
      matches: verifiedMatches,
      paginationComplete,
      reason: paginationComplete
        ? `Found ${verifiedMatches.length} verified on-chain proof(s) on Diana Testnet.`
        : `Found ${verifiedMatches.length} verified on-chain proof(s) on Diana Testnet (pagination was capped before scanning all pages).`,
    };
  }

  if (!paginationComplete) {
    return {
      status: "INCOMPLETE",
      sha256Hex,
      expectedAnchorAddress,
      record: null,
      matches: [],
      paginationComplete: false,
      reason:
        "Pagination did not complete across all Diana Testnet transaction pages; proof presence is UNKNOWN / INCOMPLETE.",
    };
  }

  return {
    status: "NOT_FOUND",
    sha256Hex,
    expectedAnchorAddress,
    record: null,
    matches: [],
    paginationComplete: true,
    reason:
      "No confirmed QoreProof anchor transaction matching this SHA-256 hash was found on Diana Testnet.",
  };
}

/**
 * Fetches all paginated, deduplicated QoreProof anchor transactions issued by a `qor1…` address,
 * returning pagination completeness metadata alongside records.
 */
export async function fetchProofsByIssuerPaginated(params: {
  issuerAddress: string;
  client?: QoreChainClient;
  deps?: ProofRegistryDeps;
}): Promise<IssuerProofsResult> {
  const { issuerAddress, client, deps } = params;
  if (!isValidBech32(issuerAddress, "qor")) {
    throw new ProofRegistryError(
      "INVALID_INPUT",
      "A valid qor1 issuer address is required.",
    );
  }

  const { entries, paginationComplete, totalAvailable } =
    await fetchAllSearchPages({
      query: { "message.sender": issuerAddress },
      orderBy: "desc",
      client,
      deps,
    });

  const deduped = new Map<string, OnChainProofRecord>();
  for (const entry of entries) {
    const evaluation = evaluateOnChainProofTx({
      rawTx: entry.rawTx,
      txResponse: entry.txResponse,
    });
    if (
      evaluation.status === "VERIFIED" &&
      evaluation.record &&
      evaluation.record.issuerAddress === issuerAddress
    ) {
      const key = evaluation.record.txHash.toUpperCase();
      if (!deduped.has(key)) {
        deduped.set(key, evaluation.record);
      }
    }
  }

  const records = [...deduped.values()].sort(compareProofRecordsNewestFirst);
  return {
    records,
    paginationComplete,
    totalAvailable,
  };
}

export interface RegisterRecheckOutcome {
  displayStatus: ProofVerificationStatus;
  verifiedRecord: OnChainProofRecord | null;
  reason: string;
  tone: "success" | "warning" | "error";
  label: string;
  allowRecheck: boolean;
}

/**
 * Maps all `verifyProofByTxHash()` verification outcomes into safe UI display state.
 * Always uses fixed user-facing reason strings so raw REST/provider data can never surface.
 */
export function deriveRegisterRecheckState(
  checked: VerifyProofResult,
): RegisterRecheckOutcome {
  if (checked.status === "VERIFIED" && checked.record) {
    return {
      displayStatus: "VERIFIED",
      verifiedRecord: checked.record,
      reason: "On-chain proof transaction verified against Diana Testnet.",
      tone: "success",
      label: "VERIFIED ON-CHAIN",
      allowRecheck: false,
    };
  }
  if (
    checked.status === "PENDING_CONFIRMATION" ||
    checked.status === "NOT_FOUND" ||
    checked.status === "INCOMPLETE" ||
    checked.status === "VERIFIED"
  ) {
    const normalizedStatus: ProofVerificationStatus =
      checked.status === "VERIFIED" ? "INCOMPLETE" : checked.status;
    const label =
      normalizedStatus === "PENDING_CONFIRMATION"
        ? "PENDING CONFIRMATION (not yet verified on-chain)"
        : normalizedStatus === "NOT_FOUND"
          ? "NOT FOUND ON-CHAIN YET (pending or dropped)"
          : "INCOMPLETE / UNKNOWN";
    const reason =
      normalizedStatus === "PENDING_CONFIRMATION"
        ? "Transaction has not been confirmed on Diana Testnet yet."
        : normalizedStatus === "NOT_FOUND"
          ? "Transaction was not found on Diana Testnet yet (still pending or dropped)."
          : "Verification could not be completed across Diana Testnet records.";
    return {
      displayStatus: normalizedStatus,
      verifiedRecord: null,
      reason,
      tone: "warning",
      label,
      allowRecheck: true,
    };
  }
  const label =
    checked.status === "TX_FAILED"
      ? "TX FAILED ON-CHAIN"
      : checked.status === "HASH_MISMATCH"
        ? "HASH MISMATCH"
        : "INVALID PROOF TRANSACTION";
  const reason =
    checked.status === "TX_FAILED"
      ? "On-chain transaction failed execution on Diana Testnet."
      : checked.status === "HASH_MISMATCH"
        ? "On-chain transaction does not match this document's SHA-256 hash."
        : "On-chain transaction does not contain valid QoreProof anchor metadata.";
  return {
    displayStatus: checked.status,
    verifiedRecord: null,
    reason,
    tone: "error",
    label,
    allowRecheck: false,
  };
}

/**
 * Sanitizes unexpected runtime errors before displaying them in the UI,
 * preserving only trusted domain errors (`ProofRegistryError`, `DocumentHashError`)
 * and numeric ABCI failure codes without exposing raw transport or provider payloads.
 */
export function toSafeUiErrorMessage(
  err: unknown,
  fallbackMessage: string,
): string {
  if (err instanceof ProofRegistryError || err instanceof DocumentHashError) {
    return err.message;
  }
  if (
    err instanceof QoreTxError ||
    (err instanceof Error && err.name === "QoreTxError")
  ) {
    const abciCode = (err as { code?: unknown }).code;
    return typeof abciCode === "number"
      ? `On-chain transaction failed with ABCI code ${abciCode}.`
      : fallbackMessage;
  }
  return fallbackMessage;
}

/**
 * Backward-compatible wrapper returning only verified QoreProof records for an issuer.
 */
export async function fetchProofsByIssuer(params: {
  issuerAddress: string;
  client?: QoreChainClient;
  deps?: ProofRegistryDeps;
}): Promise<OnChainProofRecord[]> {
  const res = await fetchProofsByIssuerPaginated(params);
  return res.records;
}
