import assert from "node:assert/strict";
import test from "node:test";

import {
  bytesToBech32,
  QoreHttpError,
  txErrorFrom,
  type GetTxResponse,
} from "@qorechain/sdk";
import type { QorexNativeProvider } from "@qorechain/qorex-types";

import {
  deriveProofAnchorAddress,
  DocumentHashError,
  encodeProofMemo,
} from "../src/lib/documentHash.js";
import {
  anchorDocumentProof,
  buildProofAnchorPlan,
  buildShareableTxUrl,
  checkPreBroadcastBalance,
  deriveRegisterPreflightState,
  deriveRegisterRecheckState,
  DIANA_SAMPLE_PROOF_TX_HASH,
  evaluateOnChainProofTx,
  fetchAdvisoryAnchorFee,
  fetchProofsByIssuer,
  fetchProofsByIssuerPaginated,
  inspectPqcExtension,
  inspectPqcVerifyEvent,
  inspectProofTxByHash,
  MAX_SEARCH_PAGE_LIMIT,
  MAX_SEARCH_PAGES,
  normalizeTxHash,
  parseTxQueryParam,
  PQC_HYBRID_EXTENSION_TYPE,
  ProofRegistryError,
  toSafeUiErrorMessage,
  UNKNOWN_FEE_DISPLAY_TEXT,
  verifyProofByDocument,
  verifyProofByTxHash,
} from "../src/lib/proofRegistry.js";
import type { QorexConnectionSnapshot } from "../src/lib/qorexWallet.js";
import { copyTxShareLink } from "../src/lib/shareLink.js";

const ISSUER_ADDR = bytesToBech32(new Uint8Array(20).fill(7), "qor");
const OTHER_ADDR = bytesToBech32(new Uint8Array(20).fill(9), "qor");
const SHA256_A =
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const SHA256_B =
  "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
const TX_HASH = "A".repeat(64);

function makeNativeConnection(
  overrides: Partial<QorexConnectionSnapshot> = {},
): QorexConnectionSnapshot {
  return {
    qorAddress: ISSUER_ADDR,
    evmAddress: null,
    nativeAccountStatus: "connected",
    nativeChainRequested: "qorechain-diana",
    nativeNetworkStatus: "unverified",
    nativeChainVerified: false,
    evmChainId: null,
    evmChainIdHex: null,
    evmNetworkStatus: "unavailable",
    evmChainVerified: false,
    overallNetworkStatus: "unverified",
    wrongNetwork: false,
    networkWarning: null,
    signAndBroadcastSupported: true,
    pqcRegistered: null,
    ...overrides,
  };
}

function makeNativeProvider(capabilities = ["signAndBroadcast"]): QorexNativeProvider {
  return {
    isQoreX: true,
    capabilities,
    enable: async () => null,
    getKey: async () => ({
      name: "QoreX",
      algo: "secp256k1",
      pubKey: [],
      address: [],
      bech32Address: ISSUER_ADDR,
      isNanoLedger: false,
    }),
    signDirect: async () => {
      throw new Error("signDirect must not be called");
    },
    signAndBroadcast: async () => ({
      txHash: TX_HASH,
      code: 0,
      shield: "shielded",
    }),
    signArbitrary: async () => {
      throw new Error("signArbitrary must not be called");
    },
    experimentalSuggestChain: async () => null,
    connectProof: async () => {
      throw new Error("not used");
    },
    executeTransfer: async () => {
      throw new Error("not used");
    },
    executeRequest: async () => {
      throw new Error("not used");
    },
    listAccounts: async () => ({ accounts: [], activeIndex: 0 }),
  };
}

function makeChainTx(params: {
  txHash?: string;
  height?: string;
  code?: number;
  memo: string;
  toAddress: string;
  fromAddress?: string;
  amount?: string;
  includePqc?: boolean;
  events?: unknown;
}) {
  return {
    tx: {
      body: {
        messages: [
          {
            "@type": "/cosmos.bank.v1beta1.MsgSend",
            from_address: params.fromAddress ?? ISSUER_ADDR,
            to_address: params.toAddress,
            amount: [{ denom: "uqor", amount: params.amount ?? "1" }],
          },
        ],
        memo: params.memo,
        extension_options: params.includePqc
          ? [
              {
                "@type": PQC_HYBRID_EXTENSION_TYPE,
                algorithm_id: 1,
                pqc_signature: "base64sig==",
              },
            ]
          : [],
      },
    },
    tx_response: {
      txhash: params.txHash ?? TX_HASH,
      height: params.height ?? "11014555",
      timestamp: "2026-11-30T07:00:00Z",
      code: params.code ?? 0,
      gas_used: "189178",
      gas_wanted: "300000",
      ...(params.events !== undefined ? { events: params.events } : {}),
    },
  };
}

test("anchorDocumentProof allows native tx when EVM provider is unavailable, and verifies post-inclusion", async () => {
  const plan = buildProofAnchorPlan({
    senderAddress: ISSUER_ADDR,
    sha256Hex: SHA256_A,
    fileSize: 42,
    timestampSec: 1764480000,
    includeFileName: false,
  });

  assert.equal(plan.payload.n, undefined);
  assert.equal(plan.amount.amount, "1");
  assert.equal(plan.amount.denom, "uqor");
  assert.equal(plan.anchorAddress, deriveProofAnchorAddress(SHA256_A));

  const rawIncluded = makeChainTx({
    memo: plan.memo,
    toAddress: plan.anchorAddress,
    includePqc: true,
  });

  const result = await anchorDocumentProof({
    connection: makeNativeConnection({ evmNetworkStatus: "unavailable" }),
    plan,
    deps: {
      getBalance: async () => ({ balance: { denom: "uqor", amount: "100000" } }),
      getQorexNative: () => makeNativeProvider(["signAndBroadcast"]),
      signAndBroadcast: async (req) => {
        assert.equal(req.chainId, "qorechain-diana");
        assert.equal(req.memo, plan.memo);
        assert.equal(req.messages.length, 1);
        assert.equal(req.messages[0].typeUrl, "/cosmos.bank.v1beta1.MsgSend");
        assert.ok(req.messages[0].value instanceof Uint8Array);
        return {
          txHash: TX_HASH,
          code: 0,
          height: 11014555,
          shield: "shielded",
        };
      },
      waitForTx: async (hash) => ({
        txHash: hash,
        height: 11014555,
        code: 0,
        raw: rawIncluded,
      }),
    },
  });

  assert.equal(result.verificationStatus, "VERIFIED");
  assert.equal(result.shieldState, "shielded");
  assert.equal(result.verifiedRecord?.pqcEvidenceStatus, "present");
  assert.equal(result.verifiedRecord?.memo.h, SHA256_A);
});

test("anchorDocumentProof never marks VERIFIED when inclusion polling does not confirm tx", async () => {
  const plan = buildProofAnchorPlan({
    senderAddress: ISSUER_ADDR,
    sha256Hex: SHA256_A,
    fileSize: 42,
    timestampSec: 1764480000,
  });

  const result = await anchorDocumentProof({
    connection: makeNativeConnection(),
    plan,
    deps: {
      getBalance: async () => ({ balance: { denom: "uqor", amount: "100000" } }),
      getQorexNative: () => makeNativeProvider(["signAndBroadcast"]),
      signAndBroadcast: async () => ({
        txHash: TX_HASH,
        code: 0,
        shield: "pending",
      }),
      waitForTx: async () => {
        throw new Error("Timed out waiting for inclusion");
      },
    },
  });

  assert.equal(result.verificationStatus, "PENDING_CONFIRMATION");
  assert.equal(result.verifiedRecord, null);
  assert.equal(result.shieldState, "pending");
});

test("anchorDocumentProof keeps native Diana signing independent of EVM wrong_network while blocking wrong native chain or missing capability", async () => {
  const plan = buildProofAnchorPlan({
    senderAddress: ISSUER_ADDR,
    sha256Hex: SHA256_A,
    fileSize: 10,
    timestampSec: 1764480000,
  });
  const rawIncluded = makeChainTx({
    memo: plan.memo,
    toAddress: plan.anchorAddress,
    includePqc: true,
  });

  const nativeDespiteWrongEvm = await anchorDocumentProof({
    connection: makeNativeConnection({
      evmChainId: 9801,
      evmNetworkStatus: "wrong_network",
      nativeChainRequested: "qorechain-diana",
    }),
    plan,
    deps: {
      getBalance: async () => ({ balance: { denom: "uqor", amount: "1000" } }),
      getQorexNative: () => makeNativeProvider(["signAndBroadcast"]),
      signAndBroadcast: async (req) => {
        assert.equal(req.chainId, "qorechain-diana");
        return { txHash: TX_HASH, code: 0, height: 11014555, shield: "shielded" };
      },
      waitForTx: async (hash) => ({
        txHash: hash,
        height: 11014555,
        code: 0,
        raw: rawIncluded,
      }),
    },
  });
  assert.equal(nativeDespiteWrongEvm.verificationStatus, "VERIFIED");

  await assert.rejects(
    () =>
      anchorDocumentProof({
        connection: makeNativeConnection({
          nativeChainRequested: "qorechain-mainnet" as "qorechain-diana",
        }),
        plan,
        deps: {
          getQorexNative: () => makeNativeProvider(["signAndBroadcast"]),
        },
      }),
    (err: unknown) =>
      err instanceof ProofRegistryError && err.code === "WRONG_NETWORK",
  );

  await assert.rejects(
    () =>
      anchorDocumentProof({
        connection: makeNativeConnection({
          nativeChainRequested: null,
        }),
        plan,
        deps: {
          getQorexNative: () => makeNativeProvider(["signAndBroadcast"]),
        },
      }),
    (err: unknown) =>
      err instanceof ProofRegistryError && err.code === "WRONG_NETWORK",
  );

  await assert.rejects(
    () =>
      anchorDocumentProof({
        connection: makeNativeConnection(),
        plan,
        deps: {
          getQorexNative: () => makeNativeProvider(["listAccounts"]),
        },
      }),
    (err: unknown) =>
      err instanceof ProofRegistryError && err.code === "CAPABILITY_UNSUPPORTED",
  );
});

test("verifyProofByTxHash detects VERIFIED, HASH_MISMATCH, TX_FAILED, and absent/unknown PQC evidence", async () => {
  const anchorA = deriveProofAnchorAddress(SHA256_A);
  const memoA = encodeProofMemo({
    sha256Hex: SHA256_A,
    fileSize: 100,
    timestampSec: 1764480000,
  }).memo;

  // 1. Verified with absent PQC extension
  const verified = await verifyProofByTxHash({
    sha256Hex: SHA256_A,
    txHash: TX_HASH,
    deps: {
      getTx: async () =>
        makeChainTx({ memo: memoA, toAddress: anchorA, includePqc: false }),
    },
  });
  assert.equal(verified.status, "VERIFIED");
  assert.equal(verified.record?.pqcEvidenceStatus, "absent");

  // 2. Hash mismatch when user uploads document B against tx for document A
  const mismatch = await verifyProofByTxHash({
    sha256Hex: SHA256_B,
    txHash: TX_HASH,
    deps: {
      getTx: async () =>
        makeChainTx({ memo: memoA, toAddress: anchorA, includePqc: true }),
    },
  });
  assert.equal(mismatch.status, "HASH_MISMATCH");

  // 3. Failed on-chain tx (code != 0)
  const failed = await verifyProofByTxHash({
    sha256Hex: SHA256_A,
    txHash: TX_HASH,
    deps: {
      getTx: async () =>
        makeChainTx({
          memo: memoA,
          toAddress: anchorA,
          code: 5,
          includePqc: true,
        }),
    },
  });
  assert.equal(failed.status, "TX_FAILED");

  // 4. Missing extension_options remains unknown
  assert.equal(inspectPqcExtension({ body: {} }), "unknown");
});

test("verifyProofByDocument and fetchProofsByIssuer filter strictly for valid anchored proofs", async () => {
  const anchorA = deriveProofAnchorAddress(SHA256_A);
  const memoA = encodeProofMemo({
    sha256Hex: SHA256_A,
    fileSize: 512,
    timestampSec: 1764480000,
  }).memo;

  const validEntry = makeChainTx({
    txHash: TX_HASH,
    memo: memoA,
    toAddress: anchorA,
    includePqc: true,
  });
  const spamEntry = makeChainTx({
    txHash: "B".repeat(64),
    memo: "not-a-qoreproof-memo",
    toAddress: anchorA,
    includePqc: true,
  });

  const docVerify = await verifyProofByDocument({
    sha256Hex: SHA256_A,
    deps: {
      searchTxs: async (query) => {
        assert.equal(query["transfer.recipient"], anchorA);
        return {
          txs: [spamEntry.tx, validEntry.tx],
          tx_responses: [spamEntry.tx_response, validEntry.tx_response],
        };
      },
    },
  });

  assert.equal(docVerify.status, "VERIFIED");
  assert.equal(docVerify.matches.length, 1);
  assert.equal(docVerify.matches[0].txHash, TX_HASH);
  assert.equal(docVerify.matches[0].pqcEvidenceStatus, "present");

  const history = await fetchProofsByIssuer({
    issuerAddress: ISSUER_ADDR,
    deps: {
      searchTxs: async (query) => {
        assert.equal(query["message.sender"], ISSUER_ADDR);
        return {
          txs: [spamEntry.tx, validEntry.tx],
          tx_responses: [spamEntry.tx_response, validEntry.tx_response],
        };
      },
    },
  });

  assert.equal(history.length, 1);
  assert.equal(history[0].txHash, TX_HASH);
});

test("verifyProofByDocument paginates across pages, deduplicates mixed-case txHashes, and sorts deterministically", async () => {
  const anchorA = deriveProofAnchorAddress(SHA256_A);
  const memoA = encodeProofMemo({
    sha256Hex: SHA256_A,
    fileSize: 512,
    timestampSec: 1764480000,
  }).memo;

  const hashD = "d".repeat(64);
  const hashE = "e".repeat(64);
  const hashF = "f".repeat(64);

  const txH200 = makeChainTx({ txHash: hashD, height: "200", memo: memoA, toAddress: anchorA });
  const txH100F = makeChainTx({ txHash: hashF, height: "100", memo: memoA, toAddress: anchorA });
  const txH100EDup = makeChainTx({ txHash: hashE.toUpperCase(), height: "100", memo: memoA, toAddress: anchorA });
  const txH100E = makeChainTx({ txHash: hashE, height: "100", memo: memoA, toAddress: anchorA });

  const seenPages: number[] = [];
  const result = await verifyProofByDocument({
    sha256Hex: SHA256_A,
    deps: {
      pageLimit: 2,
      searchTxs: async (_query, opts) => {
        seenPages.push(opts?.page ?? 0);
        if (opts?.page === 1) {
          return {
            total: "4",
            pagination: null as unknown as undefined,
            txs: [txH200.tx, txH100F.tx],
            tx_responses: [txH200.tx_response, txH100F.tx_response],
          };
        }
        return {
          total: "4",
          pagination: null as unknown as undefined,
          txs: [txH100EDup.tx, txH100E.tx],
          tx_responses: [txH100EDup.tx_response, txH100E.tx_response],
        };
      },
    },
  });

  assert.deepEqual(seenPages, [1, 2]);
  assert.equal(result.status, "VERIFIED");
  assert.equal(result.paginationComplete, true);
  assert.equal(result.matches.length, 3);
  assert.deepEqual(
    result.matches.map((m) => m.txHash),
    [hashE.toUpperCase(), hashF.toUpperCase(), hashD.toUpperCase()],
  );
  assert.equal(result.record?.txHash, hashE.toUpperCase());
});

test("verifyProofByDocument returns INCOMPLETE (never NOT_FOUND) on changing total, total=0 with items, short page, and missing total with next_key", async () => {
  const anchorA = deriveProofAnchorAddress(SHA256_A);
  const spam = makeChainTx({ txHash: "b".repeat(64), memo: "unrelated", toAddress: anchorA });

  // 1. Changing total across pages
  const changingTotal = await verifyProofByDocument({
    sha256Hex: SHA256_A,
    deps: {
      pageLimit: 1,
      searchTxs: async (_q, opts) => ({
        total: opts?.page === 1 ? "2" : "5",
        txs: [spam.tx],
        tx_responses: [spam.tx_response],
      }),
    },
  });
  assert.equal(changingTotal.status, "INCOMPLETE");
  assert.equal(changingTotal.paginationComplete, false);

  // 2. total=0 with non-empty results
  const zeroWithItems = await verifyProofByDocument({
    sha256Hex: SHA256_A,
    deps: {
      pageLimit: 2,
      searchTxs: async () => ({
        total: "0",
        txs: [spam.tx],
        tx_responses: [spam.tx_response],
      }),
    },
  });
  assert.equal(zeroWithItems.status, "INCOMPLETE");
  assert.equal(zeroWithItems.paginationComplete, false);

  // 3. Empty top-level total falls back to pagination.total cleanly
  const emptyTopTotal = await verifyProofByDocument({
    sha256Hex: SHA256_A,
    deps: {
      pageLimit: 2,
      searchTxs: async () => ({
        total: "",
        pagination: { next_key: null, total: "1" },
        txs: [spam.tx],
        tx_responses: [spam.tx_response],
      }),
    },
  });
  assert.equal(emptyTopTotal.status, "NOT_FOUND");
  assert.equal(emptyTopTotal.paginationComplete, true);

  // 4. Short page before reported total
  const shortPage = await verifyProofByDocument({
    sha256Hex: SHA256_A,
    deps: {
      pageLimit: 3,
      searchTxs: async () => ({
        total: "5",
        txs: [spam.tx, spam.tx],
        tx_responses: [spam.tx_response, spam.tx_response],
      }),
    },
  });
  assert.equal(shortPage.status, "INCOMPLETE");
  assert.equal(shortPage.paginationComplete, false);

  // 5. Missing total with next_key stops immediately with bounded maxPages
  let nextKeyCalls = 0;
  const withNextKey = await verifyProofByDocument({
    sha256Hex: SHA256_A,
    deps: {
      pageLimit: 1,
      maxPages: 2,
      searchTxs: async () => {
        nextKeyCalls++;
        return {
          pagination: { next_key: "cursor-page-2" },
          txs: [spam.tx],
          tx_responses: [spam.tx_response],
        };
      },
    },
  });
  assert.equal(nextKeyCalls, 1);
  assert.equal(withNextKey.status, "INCOMPLETE");
  assert.equal(withNextKey.paginationComplete, false);

  // 6. Full page without total hitting maxPages cap
  const capped = await verifyProofByDocument({
    sha256Hex: SHA256_A,
    deps: {
      pageLimit: 1,
      maxPages: 2,
      searchTxs: async () => ({
        txs: [spam.tx],
        tx_responses: [spam.tx_response],
      }),
    },
  });
  assert.equal(capped.status, "INCOMPLETE");
  assert.equal(capped.paginationComplete, false);
});

test("pagination rejects out-of-bounds maxPages and pageLimit overrides", async () => {
  const invalidCases: Array<{ pageLimit?: number; maxPages?: number }> = [
    { maxPages: MAX_SEARCH_PAGES + 1 },
    { pageLimit: MAX_SEARCH_PAGE_LIMIT + 1 },
    { maxPages: 0 },
    { pageLimit: -1 },
    { pageLimit: Number.NaN },
    { maxPages: Number.POSITIVE_INFINITY },
    { pageLimit: 1.5 },
  ];

  for (const overrides of invalidCases) {
    await assert.rejects(
      () =>
        verifyProofByDocument({
          sha256Hex: SHA256_A,
          deps: {
            ...overrides,
            searchTxs: async () => ({ txs: [], tx_responses: [] }),
          },
        }),
      (err: unknown) =>
        err instanceof ProofRegistryError && err.code === "INVALID_INPUT",
    );
  }
});

test("verifyProofByTxHash handles 404/400 not-found, non-404 HTTP errors, timeouts, network errors, and malformed responses", async () => {
  for (const status of [500, 502, 503]) {
    await assert.rejects(
      () =>
        verifyProofByTxHash({
          sha256Hex: SHA256_A,
          txHash: TX_HASH,
          deps: {
            getTx: async () => {
              throw new QoreHttpError(status, "https://api.example/tx", "not found");
            },
          },
        }),
      (err: unknown) =>
        err instanceof ProofRegistryError &&
        err.code === "HTTP_ERROR" &&
        !err.message.includes("not found"),
    );
  }

  const notFound400 = await verifyProofByTxHash({
    sha256Hex: SHA256_A,
    txHash: TX_HASH,
    deps: {
      getTx: async () => {
        throw new QoreHttpError(400, "https://api.example/tx", "tx (ABC) not found");
      },
    },
  });
  assert.equal(notFound400.status, "NOT_FOUND");

  await assert.rejects(
    () =>
      verifyProofByTxHash({
        sha256Hex: SHA256_A,
        txHash: TX_HASH,
        deps: {
          getTx: async () => {
            const e = new Error("aborted");
            e.name = "AbortError";
            throw e;
          },
        },
      }),
    (err: unknown) => err instanceof ProofRegistryError && err.code === "TIMEOUT",
  );

  await assert.rejects(
    () =>
      verifyProofByTxHash({
        sha256Hex: SHA256_A,
        txHash: TX_HASH,
        deps: {
          getTx: async () => {
            throw new TypeError("Failed to fetch");
          },
        },
      }),
    (err: unknown) =>
      err instanceof ProofRegistryError && err.code === "NETWORK_UNAVAILABLE",
  );

  for (const malformed of [null, [], "raw-string"]) {
    await assert.rejects(
      () =>
        verifyProofByTxHash({
          sha256Hex: SHA256_A,
          txHash: TX_HASH,
          deps: {
            getTx: async () => malformed as unknown as GetTxResponse,
          },
        }),
      (err: unknown) =>
        err instanceof ProofRegistryError && err.code === "MALFORMED_RESPONSE",
    );
  }
});

test("malformed search responses, invalid heights, and transport errors are normalized safely", async () => {
  const anchorA = deriveProofAnchorAddress(SHA256_A);
  const memoA = encodeProofMemo({
    sha256Hex: SHA256_A,
    fileSize: 10,
    timestampSec: 1764480000,
  }).memo;

  const badTx = makeChainTx({ memo: memoA, toAddress: anchorA, height: "abc" });
  const badHeight = evaluateOnChainProofTx({
    rawTx: badTx.tx,
    txResponse: badTx.tx_response,
  });
  assert.equal(badHeight.status, "INVALID_PROOF_TX");

  await assert.rejects(
    () =>
      verifyProofByDocument({
        sha256Hex: SHA256_A,
        deps: {
          searchTxs: async () => ({
            txs: [{}],
            tx_responses: [],
          }),
        },
      }),
    (err: unknown) =>
      err instanceof ProofRegistryError && err.code === "MALFORMED_RESPONSE",
  );

  await assert.rejects(
    () =>
      verifyProofByDocument({
        sha256Hex: SHA256_A,
        deps: {
          searchTxs: async () => ({
            txs: [{}],
            tx_responses: [{ txhash: "  ", height: "1", code: 0 }],
          }),
        },
      }),
    (err: unknown) =>
      err instanceof ProofRegistryError && err.code === "MALFORMED_RESPONSE",
  );

  await assert.rejects(
    () =>
      verifyProofByDocument({
        sha256Hex: SHA256_A,
        deps: {
          searchTxs: async () => {
            const e = new Error("aborted");
            e.name = "AbortError";
            throw e;
          },
        },
      }),
    (err: unknown) => err instanceof ProofRegistryError && err.code === "TIMEOUT",
  );

  await assert.rejects(
    () =>
      verifyProofByDocument({
        sha256Hex: SHA256_A,
        deps: {
          searchTxs: async () => {
            throw new TypeError("Failed to fetch");
          },
        },
      }),
    (err: unknown) =>
      err instanceof ProofRegistryError && err.code === "NETWORK_UNAVAILABLE",
  );

  await assert.rejects(
    () =>
      verifyProofByDocument({
        sha256Hex: SHA256_A,
        deps: {
          searchTxs: async () => {
            throw new QoreHttpError(503, "https://api.example/txs", "secret-backend-trace");
          },
        },
      }),
    (err: unknown) =>
      err instanceof ProofRegistryError &&
      err.code === "HTTP_ERROR" &&
      !err.message.includes("secret-backend-trace"),
  );
});

test("fetchProofsByIssuerPaginated exposes completeness (including maxPages cap) and fetchProofsByIssuer remains an array", async () => {
  const anchorA = deriveProofAnchorAddress(SHA256_A);
  const memoA = encodeProofMemo({
    sha256Hex: SHA256_A,
    fileSize: 64,
    timestampSec: 1764480000,
  }).memo;

  const tx1 = makeChainTx({ txHash: "1".repeat(64), height: "10", memo: memoA, toAddress: anchorA });
  const tx2 = makeChainTx({ txHash: "2".repeat(64), height: "20", memo: memoA, toAddress: anchorA });

  const searchTxs = async (_q: Record<string, string | number>, opts?: { page?: number }) => {
    if (opts?.page === 1) {
      return {
        total: "2",
        txs: [tx1.tx],
        tx_responses: [tx1.tx_response],
      };
    }
    return {
      total: "2",
      txs: [tx2.tx],
      tx_responses: [tx2.tx_response],
    };
  };

  const paginated = await fetchProofsByIssuerPaginated({
    issuerAddress: ISSUER_ADDR,
    deps: { pageLimit: 1, searchTxs },
  });
  assert.equal(paginated.paginationComplete, true);
  assert.equal(paginated.totalAvailable, 2);
  assert.deepEqual(
    paginated.records.map((r) => r.txHash),
    ["2".repeat(64), "1".repeat(64)],
  );

  const capped = await fetchProofsByIssuerPaginated({
    issuerAddress: ISSUER_ADDR,
    deps: {
      pageLimit: 1,
      maxPages: 2,
      searchTxs: async (_q, opts) => ({
        total: "5",
        txs: opts?.page === 1 ? [tx1.tx] : [tx2.tx],
        tx_responses: opts?.page === 1 ? [tx1.tx_response] : [tx2.tx_response],
      }),
    },
  });
  assert.equal(capped.paginationComplete, false);
  assert.equal(capped.totalAvailable, 5);
  assert.deepEqual(
    capped.records.map((r) => r.txHash),
    ["2".repeat(64), "1".repeat(64)],
  );

  const legacy = await fetchProofsByIssuer({
    issuerAddress: ISSUER_ADDR,
    deps: { pageLimit: 1, searchTxs },
  });
  assert.equal(Array.isArray(legacy), true);
  assert.deepEqual(
    legacy.map((r) => r.txHash),
    ["2".repeat(64), "1".repeat(64)],
  );
});

test("checkPreBroadcastBalance returns immediately from native balance without awaiting hanging fee endpoint", async () => {
  let feeCalled = false;
  const neverResolves = new Promise<string>(() => {});

  const preflight = await checkPreBroadcastBalance({
    senderAddress: ISSUER_ADDR,
    deps: {
      getBalance: async () => ({ balance: { denom: "uqor", amount: "1" } }),
      estimateFeeUqor: async () => {
        feeCalled = true;
        return neverResolves;
      },
    },
  });

  assert.equal(feeCalled, false);
  assert.equal(preflight.balanceConfirmed, true);
  assert.equal(preflight.balanceUqor, "1");
  assert.equal(preflight.sufficient, true);
  assert.equal(preflight.balanceErrorCode, null);
});

test("fetchAdvisoryAnchorFee handles valid estimates, errors, malformed outputs, and bounded timeouts without fallback fees", async () => {
  const okFee = await fetchAdvisoryAnchorFee({
    gasLimit: 300_000,
    deps: {
      estimateFeeUqor: async () => "45000",
    },
  });
  assert.equal(okFee.feeEstimateAvailable, true);
  assert.equal(okFee.estimatedFeeUqor, "45000");
  assert.match(okFee.feeDisplayText, /advisory/i);

  const failedFee = await fetchAdvisoryAnchorFee({
    gasLimit: 300_000,
    deps: {
      estimateFeeUqor: async () => {
        throw new Error("feemarket endpoint unavailable");
      },
    },
  });
  assert.equal(failedFee.feeEstimateAvailable, false);
  assert.equal(failedFee.estimatedFeeUqor, null);
  assert.equal(failedFee.feeDisplayText, UNKNOWN_FEE_DISPLAY_TEXT);

  const malformedFee = await fetchAdvisoryAnchorFee({
    gasLimit: 300_000,
    deps: {
      estimateFeeUqor: async () => "45.5",
    },
  });
  assert.equal(malformedFee.feeEstimateAvailable, false);
  assert.equal(malformedFee.estimatedFeeUqor, null);
  assert.equal(malformedFee.feeDisplayText, UNKNOWN_FEE_DISPLAY_TEXT);

  const hangingFee = await fetchAdvisoryAnchorFee({
    gasLimit: 300_000,
    timeoutMs: 20,
    deps: {
      estimateFeeUqor: () => new Promise<string>(() => {}),
    },
  });
  assert.equal(hangingFee.feeEstimateAvailable, false);
  assert.equal(hangingFee.estimatedFeeUqor, null);
  assert.equal(hangingFee.feeDisplayText, UNKNOWN_FEE_DISPLAY_TEXT);
});

test("anchorDocumentProof succeeds with >= 1 uqor even if fee estimation would hang/fail and skips estimateFeeUqor", async () => {
  const plan = buildProofAnchorPlan({
    senderAddress: ISSUER_ADDR,
    sha256Hex: SHA256_A,
    fileSize: 42,
    timestampSec: 1764480000,
  });
  const rawIncluded = makeChainTx({
    memo: plan.memo,
    toAddress: plan.anchorAddress,
    includePqc: true,
  });

  let feeCalls = 0;
  let broadcastCalls = 0;
  const result = await anchorDocumentProof({
    connection: makeNativeConnection(),
    plan,
    deps: {
      getBalance: async () => ({ balance: { denom: "uqor", amount: "10" } }),
      estimateFeeUqor: async () => {
        feeCalls += 1;
        throw new Error("fee endpoint down");
      },
      getQorexNative: () => makeNativeProvider(["signAndBroadcast"]),
      signAndBroadcast: async () => {
        broadcastCalls += 1;
        return { txHash: TX_HASH, code: 0, height: 11014555, shield: "shielded" };
      },
      waitForTx: async (hash) => ({
        txHash: hash,
        height: 11014555,
        code: 0,
        raw: rawIncluded,
      }),
    },
  });

  assert.equal(feeCalls, 0);
  assert.equal(broadcastCalls, 1);
  assert.equal(result.verificationStatus, "VERIFIED");
});

test("confirmed balance < 1 uqor (0 uqor) blocks preflight and anchorDocumentProof before signAndBroadcast", async () => {
  const plan = buildProofAnchorPlan({
    senderAddress: ISSUER_ADDR,
    sha256Hex: SHA256_A,
    fileSize: 42,
    timestampSec: 1764480000,
  });

  const preflight = await checkPreBroadcastBalance({
    senderAddress: ISSUER_ADDR,
    deps: {
      getBalance: async () => ({ balance: { denom: "uqor", amount: "0" } }),
    },
  });
  assert.equal(preflight.balanceConfirmed, true);
  assert.equal(preflight.sufficient, false);
  assert.equal(preflight.balanceErrorCode, "INSUFFICIENT_BALANCE");

  let broadcastCalls = 0;
  await assert.rejects(
    () =>
      anchorDocumentProof({
        connection: makeNativeConnection(),
        plan,
        deps: {
          getBalance: async () => ({ balance: { denom: "uqor", amount: "0" } }),
          getQorexNative: () => makeNativeProvider(["signAndBroadcast"]),
          signAndBroadcast: async () => {
            broadcastCalls += 1;
            return { txHash: TX_HASH, code: 0 };
          },
        },
      }),
    (err: unknown) =>
      err instanceof ProofRegistryError && err.code === "INSUFFICIENT_BALANCE",
  );
  assert.equal(broadcastCalls, 0);
});

test("balance lookup failure and malformed balance responses block before signAndBroadcast", async () => {
  const plan = buildProofAnchorPlan({
    senderAddress: ISSUER_ADDR,
    sha256Hex: SHA256_A,
    fileSize: 42,
    timestampSec: 1764480000,
  });

  const failureCases: Array<{
    getBalance: () => Promise<never>;
    expectedCode: string;
  }> = [
    {
      getBalance: async () => {
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      },
      expectedCode: "TIMEOUT",
    },
    {
      getBalance: async () => {
        throw new TypeError("Failed to fetch");
      },
      expectedCode: "NETWORK_UNAVAILABLE",
    },
    {
      getBalance: async () => {
        throw new QoreHttpError(503, "https://api.example/balance", "internal body leak must not appear");
      },
      expectedCode: "HTTP_ERROR",
    },
  ];

  for (const c of failureCases) {
    const preflight = await checkPreBroadcastBalance({
      senderAddress: ISSUER_ADDR,
      deps: { getBalance: c.getBalance },
    });
    assert.equal(preflight.balanceConfirmed, false);
    assert.equal(preflight.sufficient, false);
    assert.equal(preflight.balanceErrorCode, c.expectedCode);
    assert.equal(preflight.statusMessage.includes("internal body leak"), false);

    let broadcastCalls = 0;
    await assert.rejects(
      () =>
        anchorDocumentProof({
          connection: makeNativeConnection(),
          plan,
          deps: {
            getBalance: c.getBalance,
            getQorexNative: () => makeNativeProvider(["signAndBroadcast"]),
            signAndBroadcast: async () => {
              broadcastCalls += 1;
              return { txHash: TX_HASH, code: 0 };
            },
          },
        }),
      (err: unknown) =>
        err instanceof ProofRegistryError && err.code === c.expectedCode,
    );
    assert.equal(broadcastCalls, 0);
  }

  const malformedPayloads: unknown[] = [
    null,
    {},
    { balance: null },
    { balance: { denom: "uatom", amount: "1000" } },
    { balance: { denom: "uqor", amount: "-5" } },
    { balance: { denom: "uqor", amount: "1.5" } },
    { balance: { denom: "uqor", amount: "abc" } },
  ];
  for (const payload of malformedPayloads) {
    const preflight = await checkPreBroadcastBalance({
      senderAddress: ISSUER_ADDR,
      deps: { getBalance: async () => payload as { balance: { denom: string; amount: string } } },
    });
    assert.equal(preflight.balanceConfirmed, false);
    assert.equal(preflight.sufficient, false);
    assert.equal(preflight.balanceErrorCode, "MALFORMED_RESPONSE");

    let broadcastCalls = 0;
    await assert.rejects(
      () =>
        anchorDocumentProof({
          connection: makeNativeConnection(),
          plan,
          deps: {
            getBalance: async () => payload as { balance: { denom: string; amount: string } },
            getQorexNative: () => makeNativeProvider(["signAndBroadcast"]),
            signAndBroadcast: async () => {
              broadcastCalls += 1;
              return { txHash: TX_HASH, code: 0 };
            },
          },
        }),
      (err: unknown) =>
        err instanceof ProofRegistryError && err.code === "MALFORMED_RESPONSE",
    );
    assert.equal(broadcastCalls, 0);
  }
});

test("deriveRegisterPreflightState enforces active sender matching, prevents stale balance reuse, and decouples fee loading", () => {
  const baseInput = {
    hasPlan: true,
    activeSenderAddress: ISSUER_ADDR,
    hasSender: true,
    missingCapability: false,
    submitting: false,
    hashing: false,
    balanceLoading: false,
    feeLoading: false,
    advisoryFee: null,
  };

  const loadingState = deriveRegisterPreflightState({
    ...baseInput,
    balanceLoading: true,
    balanceCheck: null,
  });
  assert.equal(loadingState.canBroadcast, false);
  assert.equal(loadingState.balanceTone, "loading");

  const staleSenderState = deriveRegisterPreflightState({
    ...baseInput,
    activeSenderAddress: ISSUER_ADDR,
    balanceCheck: {
      senderAddress: OTHER_ADDR,
      balanceUqor: "100000",
      balanceConfirmed: true,
      transferAmountUqor: "1",
      sufficient: true,
      balanceErrorCode: null,
      statusMessage: "Confirmed native balance: 100000 uqor.",
    },
  });
  assert.equal(staleSenderState.canBroadcast, false);
  assert.equal(staleSenderState.balanceTone, "error");
  assert.equal(staleSenderState.showRetryBalance, true);

  const insufficientState = deriveRegisterPreflightState({
    ...baseInput,
    balanceCheck: {
      senderAddress: ISSUER_ADDR,
      balanceUqor: "0",
      balanceConfirmed: true,
      transferAmountUqor: "1",
      sufficient: false,
      balanceErrorCode: "INSUFFICIENT_BALANCE",
      statusMessage: "Confirmed balance (0 uqor) is below the required 1 uqor anchor transfer.",
    },
  });
  assert.equal(insufficientState.canBroadcast, false);
  assert.equal(insufficientState.balanceTone, "insufficient");

  // Confirmed >= 1 uqor for active sender stays ready even when fee is still loading or exceeds balance.
  const confirmedWithHangingFee = deriveRegisterPreflightState({
    ...baseInput,
    feeLoading: true,
    balanceCheck: {
      senderAddress: ISSUER_ADDR,
      balanceUqor: "1",
      balanceConfirmed: true,
      transferAmountUqor: "1",
      sufficient: true,
      balanceErrorCode: null,
      statusMessage: "Confirmed native balance: 1 uqor (>= 1 uqor required for anchor transfer).",
    },
  });
  assert.equal(confirmedWithHangingFee.canBroadcast, true);
  assert.equal(confirmedWithHangingFee.balanceTone, "ok");

  const confirmedWithLargeAdvisoryFee = deriveRegisterPreflightState({
    ...baseInput,
    advisoryFee: {
      estimatedFeeUqor: "45000",
      feeEstimateAvailable: true,
      feeDisplayText: "~45000 uqor (advisory estimate — QoreX determines final fee)",
    },
    balanceCheck: {
      senderAddress: ISSUER_ADDR,
      balanceUqor: "10",
      balanceConfirmed: true,
      transferAmountUqor: "1",
      sufficient: true,
      balanceErrorCode: null,
      statusMessage: "Confirmed native balance: 10 uqor (>= 1 uqor required for anchor transfer).",
    },
  });
  assert.equal(confirmedWithLargeAdvisoryFee.canBroadcast, true);
  assert.match(confirmedWithLargeAdvisoryFee.feeDisplayText, /advisory/i);

  const confirmedWithUnavailableFee = deriveRegisterPreflightState({
    ...baseInput,
    advisoryFee: {
      estimatedFeeUqor: null,
      feeEstimateAvailable: false,
      feeDisplayText: UNKNOWN_FEE_DISPLAY_TEXT,
    },
    balanceCheck: {
      senderAddress: ISSUER_ADDR,
      balanceUqor: "1",
      balanceConfirmed: true,
      transferAmountUqor: "1",
      sufficient: true,
      balanceErrorCode: null,
      statusMessage: "Confirmed native balance: 1 uqor (>= 1 uqor required for anchor transfer).",
    },
  });
  assert.equal(confirmedWithUnavailableFee.canBroadcast, true);
  assert.equal(confirmedWithUnavailableFee.feeDisplayText, UNKNOWN_FEE_DISPLAY_TEXT);
});

test("anchorDocumentProof performs live balance recheck and blocks if balance dropped since earlier preflight", async () => {
  const plan = buildProofAnchorPlan({
    senderAddress: ISSUER_ADDR,
    sha256Hex: SHA256_A,
    fileSize: 42,
    timestampSec: 1764480000,
  });

  let currentBalance = "100";
  let balanceCalls = 0;
  let broadcastCalls = 0;

  const nativeProvider: QorexNativeProvider = {
    ...makeNativeProvider(["signAndBroadcast"]),
    signAndBroadcast: async () => {
      broadcastCalls += 1;
      return { txHash: TX_HASH, code: 0, shield: "shielded" };
    },
  };

  const deps = {
    getBalance: async () => {
      balanceCalls += 1;
      return { balance: { denom: "uqor", amount: currentBalance } };
    },
    getQorexNative: () => nativeProvider,
  };

  const initialPreflight = await checkPreBroadcastBalance({
    senderAddress: ISSUER_ADDR,
    deps,
  });
  assert.equal(initialPreflight.balanceConfirmed, true);
  assert.equal(initialPreflight.sufficient, true);

  // Simulate balance dropping to 0 uqor before anchorDocumentProof executes.
  currentBalance = "0";

  await assert.rejects(
    () =>
      anchorDocumentProof({
        connection: makeNativeConnection(),
        plan,
        deps,
      }),
    (err: unknown) =>
      err instanceof ProofRegistryError && err.code === "INSUFFICIENT_BALANCE",
  );
  assert.equal(balanceCalls, 2);
  assert.equal(broadcastCalls, 0);
});

test("anchorDocumentProof surfaces QoreTxError from waitForTx as BROADCAST_FAILED without leaking raw logs", async () => {
  const plan = buildProofAnchorPlan({
    senderAddress: ISSUER_ADDR,
    sha256Hex: SHA256_A,
    fileSize: 42,
    timestampSec: 1764480000,
  });
  const rawSecretLog = "secret-abci-internal-trace-do-not-expose";

  await assert.rejects(
    () =>
      anchorDocumentProof({
        connection: makeNativeConnection(),
        plan,
        deps: {
          getBalance: async () => ({ balance: { denom: "uqor", amount: "1000" } }),
          getQorexNative: () => makeNativeProvider(["signAndBroadcast"]),
          signAndBroadcast: async () => ({ txHash: TX_HASH, code: 0, shield: "shielded" }),
          waitForTx: async () => {
            throw txErrorFrom({
              code: 11,
              codespace: "sdk",
              rawLog: rawSecretLog,
              txHash: TX_HASH,
            });
          },
        },
      }),
    (err: unknown) => {
      assert.ok(err instanceof ProofRegistryError);
      assert.equal(err.code, "BROADCAST_FAILED");
      assert.match(err.message, /11/);
      assert.equal(err.message.includes(rawSecretLog), false);
      return true;
    },
  );
});

test("deriveRegisterRecheckState maps all verification outcomes with fixed safe reasons and never falsely displays VERIFIED", () => {
  const leakedReason = "raw REST trace leak should never reach UI";
  const anchorAddr = deriveProofAnchorAddress(SHA256_A);
  const txSample = makeChainTx({
    memo: encodeProofMemo({ sha256Hex: SHA256_A, fileSize: 10, timestampSec: 1764480000 }).memo,
    toAddress: anchorAddr,
    includePqc: true,
  });
  const validRecord = evaluateOnChainProofTx({
    rawTx: txSample.tx,
    txResponse: txSample.tx_response,
    expectedSha256Hex: SHA256_A,
  }).record!;

  const verified = deriveRegisterRecheckState({
    status: "VERIFIED",
    sha256Hex: SHA256_A,
    expectedAnchorAddress: anchorAddr,
    record: validRecord,
    matches: [validRecord],
    reason: leakedReason,
  });
  assert.equal(verified.displayStatus, "VERIFIED");
  assert.equal(verified.tone, "success");
  assert.equal(verified.allowRecheck, false);
  assert.equal(verified.reason.includes(leakedReason), false);

  // Defensive guard: VERIFIED without a verified record never surfaces as VERIFIED ON-CHAIN.
  const missingRecordVerified = deriveRegisterRecheckState({
    status: "VERIFIED",
    sha256Hex: SHA256_A,
    expectedAnchorAddress: anchorAddr,
    record: null,
    matches: [],
    reason: leakedReason,
  });
  assert.equal(missingRecordVerified.displayStatus, "INCOMPLETE");
  assert.equal(missingRecordVerified.tone, "warning");
  assert.equal(missingRecordVerified.allowRecheck, true);
  assert.equal(missingRecordVerified.reason.includes(leakedReason), false);

  const expectedCases: Array<{
    status: "PENDING_CONFIRMATION" | "NOT_FOUND" | "INCOMPLETE" | "TX_FAILED" | "HASH_MISMATCH" | "INVALID_PROOF_TX";
    tone: "warning" | "error";
    allowRecheck: boolean;
  }> = [
    { status: "PENDING_CONFIRMATION", tone: "warning", allowRecheck: true },
    { status: "NOT_FOUND", tone: "warning", allowRecheck: true },
    { status: "INCOMPLETE", tone: "warning", allowRecheck: true },
    { status: "TX_FAILED", tone: "error", allowRecheck: false },
    { status: "HASH_MISMATCH", tone: "error", allowRecheck: false },
    { status: "INVALID_PROOF_TX", tone: "error", allowRecheck: false },
  ];
  for (const c of expectedCases) {
    const outcome = deriveRegisterRecheckState({
      status: c.status,
      sha256Hex: SHA256_A,
      expectedAnchorAddress: anchorAddr,
      record: null,
      matches: [],
      reason: leakedReason,
    });
    assert.equal(outcome.displayStatus, c.status);
    assert.equal(outcome.tone, c.tone);
    assert.equal(outcome.allowRecheck, c.allowRecheck);
    assert.equal(outcome.reason.includes(leakedReason), false);
    assert.ok(outcome.reason.length > 0);
  }
});

test("toSafeUiErrorMessage sanitizes unexpected runtime errors while preserving trusted domain messages", () => {
  const domainErr = new ProofRegistryError("TIMEOUT", "Safe domain timeout message.");
  assert.equal(toSafeUiErrorMessage(domainErr, "fallback"), "Safe domain timeout message.");

  const hashErr = new DocumentHashError("FILE_TOO_LARGE", "Safe hash size error.");
  assert.equal(toSafeUiErrorMessage(hashErr, "fallback"), "Safe hash size error.");

  const txErr = txErrorFrom({ code: 7, codespace: "sdk", rawLog: "secret-trace", txHash: TX_HASH });
  const txMsg = toSafeUiErrorMessage(txErr, "fallback");
  assert.match(txMsg, /7/);
  assert.equal(txMsg.includes("secret-trace"), false);

  const unexpected = new Error("<html>internal 502 gateway trace</html>");
  assert.equal(toSafeUiErrorMessage(unexpected, "Safe generic fallback."), "Safe generic fallback.");
});

test("inspectPqcVerifyEvent parses verified pqc_hybrid_verify and matching pqc_verify policy event", () => {
  const txResponse = {
    txhash: TX_HASH,
    height: "11037575",
    code: 0,
    events: [
      {
        type: "pqc_verify",
        attributes: [
          { key: "address", value: ISSUER_ADDR, index: true },
          { key: "key_type", value: "hybrid", index: true },
          { key: "algorithm_id", value: "dilithium5", index: true },
          { key: "hybrid_mode", value: "required", index: true },
          { key: "status", value: "algorithm_active", index: true },
        ],
      },
      {
        type: "pqc_hybrid_verify",
        attributes: [
          { key: "address", value: ISSUER_ADDR, index: true },
          { key: "algorithm_id", value: "dilithium5", index: true },
          { key: "status", value: "verified", index: true },
        ],
      },
    ],
  };

  const result = inspectPqcVerifyEvent(txResponse, ISSUER_ADDR);
  assert.equal(result.status, "verified");
  assert.equal(result.rawStatus, "verified");
  assert.equal(result.issuerAddress, ISSUER_ADDR);
  assert.equal(result.algorithmId, "dilithium5");
  assert.deepEqual(result.policyEvent, {
    status: "algorithm_active",
    issuerAddress: ISSUER_ADDR,
    keyType: "hybrid",
    algorithmId: "dilithium5",
    hybridMode: "required",
  });
});

test("inspectPqcVerifyEvent rejects non-verified statuses as failed", () => {
  for (const badStatus of ["failed", "rejected", "unverified", "VERIFIED_PARTIAL"]) {
    const res = inspectPqcVerifyEvent(
      {
        events: [
          {
            type: "pqc_hybrid_verify",
            attributes: [
              { key: "address", value: ISSUER_ADDR },
              { key: "algorithm_id", value: "dilithium5" },
              { key: "status", value: badStatus },
            ],
          },
        ],
      },
      ISSUER_ADDR,
    );
    assert.equal(res.status, "failed");
    assert.equal(res.rawStatus, badStatus);
  }
});

test("inspectPqcVerifyEvent returns absent when events array has no pqc_hybrid_verify event", () => {
  const emptyEvents = inspectPqcVerifyEvent({ events: [] }, ISSUER_ADDR);
  assert.equal(emptyEvents.status, "absent");
  assert.equal(emptyEvents.policyEvent, null);

  const unrelatedEvents = inspectPqcVerifyEvent(
    {
      events: [
        {
          type: "transfer",
          attributes: [{ key: "sender", value: ISSUER_ADDR }],
        },
        {
          type: "pqc_verify",
          attributes: [
            { key: "address", value: ISSUER_ADDR },
            { key: "key_type", value: "hybrid" },
            { key: "algorithm_id", value: "dilithium5" },
            { key: "hybrid_mode", value: "required" },
            { key: "status", value: "algorithm_active" },
          ],
        },
      ],
    },
    ISSUER_ADDR,
  );
  assert.equal(unrelatedEvents.status, "absent");
  assert.equal(unrelatedEvents.policyEvent?.algorithmId, "dilithium5");
});

test("inspectPqcVerifyEvent returns malformed for corrupted events or missing required attributes", () => {
  assert.equal(inspectPqcVerifyEvent({ events: "not-an-array" }, ISSUER_ADDR).status, "malformed");
  assert.equal(inspectPqcVerifyEvent({ events: [null] }, ISSUER_ADDR).status, "malformed");
  assert.equal(inspectPqcVerifyEvent({ events: [{ type: 42 }] }, ISSUER_ADDR).status, "malformed");
  assert.equal(
    inspectPqcVerifyEvent(
      { events: [{ type: "pqc_hybrid_verify", attributes: "invalid" }] },
      ISSUER_ADDR,
    ).status,
    "malformed",
  );
  assert.equal(
    inspectPqcVerifyEvent(
      {
        events: [
          {
            type: "pqc_hybrid_verify",
            attributes: [
              { key: "address", value: ISSUER_ADDR },
              { key: "algorithm_id", value: "dilithium5" },
            ],
          },
        ],
      },
      ISSUER_ADDR,
    ).status,
    "malformed",
  );
  assert.equal(
    inspectPqcVerifyEvent(
      {
        events: [
          {
            type: "pqc_hybrid_verify",
            attributes: [
              { key: "status", value: "verified" },
              { key: "algorithm_id", value: "dilithium5" },
            ],
          },
        ],
      },
      ISSUER_ADDR,
    ).status,
    "malformed",
  );
});

test("inspectPqcVerifyEvent returns wrong_issuer on issuer mismatch and never falls back to another issuer policy", () => {
  const res = inspectPqcVerifyEvent(
    {
      events: [
        {
          type: "pqc_verify",
          attributes: [
            { key: "address", value: OTHER_ADDR },
            { key: "key_type", value: "hybrid" },
            { key: "algorithm_id", value: "dilithium5" },
            { key: "hybrid_mode", value: "required" },
            { key: "status", value: "algorithm_active" },
          ],
        },
        {
          type: "pqc_hybrid_verify",
          attributes: [
            { key: "address", value: OTHER_ADDR },
            { key: "algorithm_id", value: "dilithium5" },
            { key: "status", value: "verified" },
          ],
        },
      ],
    },
    ISSUER_ADDR,
  );
  assert.equal(res.status, "wrong_issuer");
  assert.equal(res.issuerAddress, OTHER_ADDR);
  assert.equal(res.policyEvent, null);
});

test("evaluateOnChainProofTx keeps extension presence independent from chain pqc_hybrid_verify status", () => {
  const anchorAddr = deriveProofAnchorAddress(SHA256_A);
  const memo = encodeProofMemo({
    sha256Hex: SHA256_A,
    fileSize: 42,
    timestampSec: 1764480000,
  }).memo;

  // Extension present in tx_body, but chain pqc_hybrid_verify absent
  const absentEventTx = makeChainTx({
    memo,
    toAddress: anchorAddr,
    includePqc: true,
    events: [],
  });
  const absentEval = evaluateOnChainProofTx({
    rawTx: absentEventTx.tx,
    txResponse: absentEventTx.tx_response,
    expectedSha256Hex: SHA256_A,
  });
  assert.equal(absentEval.status, "VERIFIED");
  assert.equal(absentEval.record?.pqcEvidenceStatus, "present");
  assert.equal(absentEval.record?.pqcVerifyEvent.status, "absent");

  // Extension present in tx_body, but chain pqc_hybrid_verify reports wrong issuer
  const wrongIssuerTx = makeChainTx({
    memo,
    toAddress: anchorAddr,
    includePqc: true,
    events: [
      {
        type: "pqc_hybrid_verify",
        attributes: [
          { key: "address", value: OTHER_ADDR },
          { key: "algorithm_id", value: "dilithium5" },
          { key: "status", value: "verified" },
        ],
      },
    ],
  });
  const wrongIssuerEval = evaluateOnChainProofTx({
    rawTx: wrongIssuerTx.tx,
    txResponse: wrongIssuerTx.tx_response,
    expectedSha256Hex: SHA256_A,
  });
  assert.equal(wrongIssuerEval.status, "VERIFIED");
  assert.equal(wrongIssuerEval.record?.pqcEvidenceStatus, "present");
  assert.equal(wrongIssuerEval.record?.pqcVerifyEvent.status, "wrong_issuer");
});

test("inspectProofTxByHash returns ON_CHAIN_RECORD_VERIFIED without local file and handles missing/failed/invalid transactions", async () => {
  const anchorAddr = deriveProofAnchorAddress(SHA256_A);
  const memo = encodeProofMemo({
    sha256Hex: SHA256_A,
    fileSize: 128,
    timestampSec: 1764480000,
  }).memo;
  const validChainTx = makeChainTx({
    memo,
    toAddress: anchorAddr,
    includePqc: true,
    events: [
      {
        type: "pqc_hybrid_verify",
        attributes: [
          { key: "address", value: ISSUER_ADDR },
          { key: "algorithm_id", value: "dilithium5" },
          { key: "status", value: "verified" },
        ],
      },
    ],
  });

  // Valid tx -> ON_CHAIN_RECORD_VERIFIED (never "VERIFIED")
  const validRes = await inspectProofTxByHash({
    txHash: TX_HASH.toLowerCase(),
    deps: {
      getTx: async (h) => {
        assert.equal(h, TX_HASH.toUpperCase());
        return validChainTx as GetTxResponse;
      },
    },
  });
  assert.equal(validRes.status, "ON_CHAIN_RECORD_VERIFIED");
  assert.equal(validRes.txHash, TX_HASH.toUpperCase());
  assert.equal(validRes.record?.pqcVerifyEvent.status, "verified");

  // Invalid hash -> rejected locally before network call
  let calls = 0;
  await assert.rejects(
    () =>
      inspectProofTxByHash({
        txHash: "not-a-valid-tx-hash",
        deps: {
          getTx: async () => {
            calls += 1;
            return validChainTx as GetTxResponse;
          },
        },
      }),
    (err: unknown) => err instanceof ProofRegistryError && err.code === "INVALID_INPUT",
  );
  assert.equal(calls, 0);

  // Missing tx (404) -> NOT_FOUND
  const notFoundRes = await inspectProofTxByHash({
    txHash: TX_HASH,
    deps: {
      getTx: async () => {
        throw new QoreHttpError(404, "not found", "http://localhost/tx");
      },
    },
  });
  assert.equal(notFoundRes.status, "NOT_FOUND");
  assert.equal(notFoundRes.record, null);

  // Failed on-chain tx -> TX_FAILED
  const failedChainTx = makeChainTx({
    memo,
    toAddress: anchorAddr,
    code: 5,
  });
  const failedRes = await inspectProofTxByHash({
    txHash: TX_HASH,
    deps: { getTx: async () => failedChainTx as GetTxResponse },
  });
  assert.equal(failedRes.status, "TX_FAILED");
  assert.equal(failedRes.record, null);

  // Invalid proof tx (non-QoreProof memo) -> INVALID_PROOF_TX
  const badMemoTx = makeChainTx({
    memo: "plain-memo",
    toAddress: anchorAddr,
  });
  const invalidProofRes = await inspectProofTxByHash({
    txHash: TX_HASH,
    deps: { getTx: async () => badMemoTx as GetTxResponse },
  });
  assert.equal(invalidProofRes.status, "INVALID_PROOF_TX");
  assert.equal(invalidProofRes.record, null);
});

test("parseTxQueryParam validates and normalizes ?tx= strictly and rejects invalid query values", () => {
  assert.deepEqual(parseTxQueryParam(""), {
    present: false,
    txHash: null,
    invalid: false,
  });

  const lower = DIANA_SAMPLE_PROOF_TX_HASH.toLowerCase();
  assert.deepEqual(parseTxQueryParam(`?tx=${lower}`), {
    present: true,
    txHash: DIANA_SAMPLE_PROOF_TX_HASH,
    invalid: false,
  });

  assert.deepEqual(parseTxQueryParam(`?foo=bar&tx=0x${lower}`), {
    present: true,
    txHash: DIANA_SAMPLE_PROOF_TX_HASH,
    invalid: false,
  });

  assert.deepEqual(parseTxQueryParam("?tx="), {
    present: true,
    txHash: null,
    invalid: true,
  });

  assert.deepEqual(parseTxQueryParam("?tx=<script>alert(1)</script>"), {
    present: true,
    txHash: null,
    invalid: true,
  });

  assert.deepEqual(parseTxQueryParam(`?tx=${lower}&tx=${lower}`), {
    present: true,
    txHash: null,
    invalid: true,
  });
});

test("buildShareableTxUrl constructs normalized root URL and rejects invalid hashes", () => {
  const normalizedSample = normalizeTxHash(DIANA_SAMPLE_PROOF_TX_HASH);
  assert.equal(normalizedSample, DIANA_SAMPLE_PROOF_TX_HASH);

  const built = buildShareableTxUrl(
    `0x${DIANA_SAMPLE_PROOF_TX_HASH.toLowerCase()}`,
    "https://qoreproof.example/some/subpath?foo=bar",
  );
  assert.equal(
    built,
    `https://qoreproof.example/?tx=${DIANA_SAMPLE_PROOF_TX_HASH}`,
  );

  assert.throws(
    () => buildShareableTxUrl("invalid-hash", "https://qoreproof.example"),
    (err: unknown) => err instanceof ProofRegistryError && err.code === "INVALID_INPUT",
  );
});

test("copyTxShareLink handles Clipboard API success, execCommand fallback, blocked clipboard, and invalid hashes", async () => {
  const expectedUrl = `https://qoreproof.example/?tx=${DIANA_SAMPLE_PROOF_TX_HASH}`;

  let clipboardArg = "";
  const okPrimary = await copyTxShareLink(DIANA_SAMPLE_PROOF_TX_HASH.toLowerCase(), {
    origin: "https://qoreproof.example",
    writeText: async (text) => {
      clipboardArg = text;
    },
  });
  assert.equal(clipboardArg, expectedUrl);
  assert.deepEqual(okPrimary, { url: expectedUrl, copied: true });

  // Clipboard API denied -> falls back cleanly to execCopy
  let execArg = "";
  const okFallback = await copyTxShareLink(DIANA_SAMPLE_PROOF_TX_HASH, {
    origin: "https://qoreproof.example",
    writeText: async () => {
      throw new Error("NotAllowedError");
    },
    execCopy: (text) => {
      execArg = text;
      return true;
    },
  });
  assert.equal(execArg, expectedUrl);
  assert.deepEqual(okFallback, { url: expectedUrl, copied: true });

  // Both Clipboard API and execCopy unavailable -> still returns validated URL for manual copy
  const blocked = await copyTxShareLink(DIANA_SAMPLE_PROOF_TX_HASH, {
    origin: "https://qoreproof.example",
    writeText: async () => {
      throw new Error("NotAllowedError");
    },
    execCopy: () => false,
  });
  assert.deepEqual(blocked, { url: expectedUrl, copied: false });

  await assert.rejects(
    () =>
      copyTxShareLink("invalid-hash", {
        origin: "https://qoreproof.example",
        writeText: async () => {},
      }),
    (err: unknown) => err instanceof ProofRegistryError && err.code === "INVALID_INPUT",
  );
});

test("verifyProofByTxHash preserves record.memo.h alongside computed sha256Hex on HASH_MISMATCH while inspectProofTxByHash confirms ON_CHAIN_RECORD_VERIFIED", async () => {
  const originalAnchor = deriveProofAnchorAddress(SHA256_A);
  const originalMemo = encodeProofMemo({
    sha256Hex: SHA256_A,
    fileSize: 724,
    timestampSec: 1764480000,
  }).memo;
  const txSample = makeChainTx({
    memo: originalMemo,
    toAddress: originalAnchor,
    includePqc: true,
    events: [
      {
        type: "pqc_hybrid_verify",
        attributes: [
          { key: "address", value: ISSUER_ADDR },
          { key: "algorithm_id", value: "dilithium5" },
          { key: "status", value: "verified" },
        ],
      },
    ],
  });

  // Original file matches -> VERIFIED
  const matched = await verifyProofByTxHash({
    sha256Hex: SHA256_A,
    txHash: TX_HASH,
    deps: { getTx: async () => txSample as GetTxResponse },
  });
  assert.equal(matched.status, "VERIFIED");
  assert.equal(matched.record?.memo.h, SHA256_A);
  assert.equal(matched.sha256Hex, SHA256_A);

  // Modified file differs -> HASH_MISMATCH with both hashes exposed for comparison
  const mismatched = await verifyProofByTxHash({
    sha256Hex: SHA256_B,
    txHash: TX_HASH,
    deps: { getTx: async () => txSample as GetTxResponse },
  });
  assert.equal(mismatched.status, "HASH_MISMATCH");
  assert.equal(mismatched.record?.memo.h, SHA256_A);
  assert.equal(mismatched.sha256Hex, SHA256_B);
  assert.notEqual(mismatched.expectedAnchorAddress, mismatched.record?.recipientAddress);

  // Tx-only inspection still distinguishes on-chain record validity from document integrity
  const recordOnly = await inspectProofTxByHash({
    txHash: TX_HASH,
    deps: { getTx: async () => txSample as GetTxResponse },
  });
  assert.equal(recordOnly.status, "ON_CHAIN_RECORD_VERIFIED");
  assert.equal(recordOnly.record?.memo.h, SHA256_A);
});
