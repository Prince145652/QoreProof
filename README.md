# QoreProof — Diana Testnet Document Notary

QoreProof is a Vite + React + TypeScript document notarization and post-quantum proof auditing dApp built for **QoreChain Diana Testnet** (`qorechain-diana`, EVM chain ID `9800` / `0x2648`) using `@qorechain/sdk` and `@qorechain/qorex-types`.

Documents are hashed locally in the browser using Web Crypto `SHA-256`—file contents never leave the user's device—and anchored on-chain via **QoreX** native `signAndBroadcast` transactions with preflight safety checks, independent on-chain PQC verification inspection, wallet-free verification links, and local tamper-detection demonstrations.

---

## Problem Statement & Overview

Traditional timestamping and cloud notarization services suffer from two common flaws:
1. **Privacy exposure:** Uploading contracts, academic records, or legal filings to third-party servers reveals confidential document contents.
2. **Opaque & quantum-vulnerable trust assumptions:** Most portals either trust centralized database timestamps or rely solely on classical signatures without distinguishing wallet metadata from node-verified post-quantum execution events.

QoreProof solves this by keeping raw documents strictly in browser memory while publishing a minimal, verifiable cryptographic commitment (`SHA-256` + deterministic `qor1…` anchor transfer) on **QoreChain Diana Testnet**, accompanied by read-only verification of real node-emitted **ML-DSA-87 / Dilithium5 (`pqc_hybrid_verify`)** events.

---

## Architecture Overview

| Layer | File(s) | Responsibility |
| --- | --- | --- |
| Local Hashing, Memos & Tamper Simulation | `src/lib/documentHash.ts` | Web Crypto `SHA-256` hashing (`MAX_DOCUMENT_BYTES = 100 MiB`), deterministic `qor1…` anchor address derivation, 256-byte UTF-8 v1 JSON memo encoding/parsing, non-mutating 1-byte tamper helper (`createModifiedCopyBytes`), and `runLocalTamperSimulation()` |
| QoreX Wallet Session | `src/lib/qorexWallet.ts`, `src/context/WalletContext.tsx`, `src/hooks/useWallet.ts`, `src/components/WalletBar.tsx` | Passive QoreX discovery (native + EIP-6963), independent `qorechain-diana` & EVM `9800` status reporting, PQC account key lookup, and event subscriptions |
| On-Chain Anchor, PQC Event Audit & URL Validation | `src/lib/proofRegistry.ts`, `src/lib/qoreClient.ts` | `uqor` balance preflight, bounded advisory fee lookup, `anchorDocumentProof()`, `evaluateOnChainProofTx()`, `inspectPqcExtension()`, `inspectPqcVerifyEvent()`, `verifyProofByDocument()`, `verifyProofByTxHash()`, `inspectProofTxByHash()`, `parseTxQueryParam()`, `buildShareableTxUrl()`, and `fetchProofsByIssuerPaginated()` |
| Shareable URLs & Clipboard Fallback | `src/lib/shareLink.ts` | `copyTxShareLink()` using normalized `/?tx=<TX_HASH>` URLs with `navigator.clipboard.writeText`, `document.execCommand("copy")` textarea fallback, and manual read-only copy output |
| UI Components & Theme | `src/App.tsx`, `src/components/RegisterProofCard.tsx`, `src/components/VerifyProofCard.tsx`, `src/components/ProofHistoryList.tsx`, `src/styles/dashboard.css` | Initial `?tx=` routing, client-side registration & preflight UI, wallet-free sample verification, side-by-side `HASH_MISMATCH` inspection, local tamper simulation UI, proof history table, and responsive mobile layout |
| Local Tamper Fixture | `public/sample-qoreproof-demo.pdf` | Fictional `724`-byte PDF 1.4 asset (`Document ID: QP-DEMO-2026-001`) used strictly for offline local tamper simulation |

---

## Diana Testnet Integration & SHA-256 Verification

### How Local SHA-256 Anchoring Works
1. **In-browser digest:** `hashDocumentFile()` hashes the selected file locally via `crypto.subtle.digest("SHA-256", ...)` (`MAX_DOCUMENT_BYTES = 100 MiB`). The file is never uploaded or persisted externally.
2. **Deterministic anchor recipient:** `deriveProofAnchorAddress()` maps the first `20` bytes of the `32`-byte SHA-256 digest to a valid Bech32 QoreChain address (`bytesToBech32(digestBytes.slice(0, 20), "qor")`).
3. **256-byte v1 public memo:** `encodeProofMemo()` builds compact JSON (`{ v: 1, h, s, t, n? }`) strictly capped at `MAX_MEMO_UTF8_BYTES = 256`. Filenames are **excluded by default** (`includeFileName = false`) because on-chain memos are permanently public; optional filenames strip control characters and truncate safely at UTF-8 code-point boundaries.
4. **Anchor transaction:** A Cosmos `MsgSend` transfers `1 uqor` (`0.000001 QOR`) to the hash-derived `qor1…` anchor address with the v1 memo (`gasLimit: 300000` hint).
5. **Independent verification (`verifyProofByTxHash` & `verifyProofByDocument`):**
   - **Document Integrity Verified (`VERIFIED ON DIANA TESTNET` + `DOCUMENT SHA-256 VERIFIED`):** Only shown when a locally computed file `SHA-256` matches both the on-chain `memo.h` and `MsgSend.to_address === deriveProofAnchorAddress(sha256Hex)` on a `code === 0` transaction.
   - **Tx Record Only (`ON-CHAIN RECORD VERIFIED` + `DOCUMENT SHA-256 NOT CHECKED (NO FILE)`):** Used by `inspectProofTxByHash()` for wallet-free transaction lookups (via `Inspect Live Testnet Sample` or `/?tx=<TX_HASH>`) without a local file upload, preventing tx validity from being conflated with file integrity.

### QoreX Wallet & Preflight Safety
- Uses `@qorechain/qorex-types` passive discovery (`getQorexNative`, `discoverQorexEip1193`) with no approval prompt on initial mount and no fallback to `window.ethereum`.
- Keeps **Cosmos native** (`qorechain-diana`) and **EVM** (`9800` / `0x2648`) lanes independent.
- Enforces live native `uqor >= 1` balance preflight (`checkPreBroadcastBalance()`) with active-sender matching before calling `qorexSignAndBroadcast()`.
- Decouples advisory fee estimation (`fetchAdvisoryAnchorFee()`, `4_000 ms` timeout) so slow/unavailable fee endpoints never block confirmed balances or fabricate fallback fees.

---

## PQC Verification Evidence (`extension_options` vs. Chain Events)

QoreProof deliberately avoids trusting client wallet flags and separates **two independent on-chain evidence layers**:

1. **Tx PQC Extension (`extension_options` -> `pqcEvidenceStatus`):**
   - `inspectPqcExtension()` checks whether `tx.body.extension_options` contains `@type === "/qorechain.pqc.v1.PQCHybridSignature"` with a non-empty `pqc_signature` string (`present`, `absent`, or `unknown`).
   - Presence of an extension envelope alone **does not** prove consensus verification.
2. **Chain PQC Verification (`tx_response.events` -> `pqcVerifyEvent`):**
   - `inspectPqcVerifyEvent(txResponse, expectedIssuerAddress)` inspects validator-emitted ABCI events in `tx_response.events`:
     - **`pqc_hybrid_verify`:** Displays `VERIFIED` **only** when `status === "verified"` **and** the event's `address` attribute matches the transaction sender (`send.fromAddress`). Non-verified values render `FAILED`, sender mismatches render `ISSUER MISMATCH`, missing events render `ABSENT`, and corrupted payloads/attributes render `MALFORMED`.
     - **`pqc_verify` policy metadata:** Extracts `algorithm_id`, `key_type`, `hybrid_mode`, and `status` strictly for the matching issuer address (never falling back to another issuer's policy event).

---

## Live Testnet Sample & Tamper Detection Walkthrough

### 1. Live Diana Testnet Sample (Read-Only, Wallet-Free)
You can inspect a real anchored transaction on Diana Testnet immediately without connecting a wallet or uploading a file:
- **Tx Hash:** `A02612F4B22557273E3ADB55803D5A06F6403433F50EC4D1E82E143AA0A170C5`
- **Block Height:** `11037575`
- **Issuer:** `qor1r8k52ql0484uwdg0kah8qludkzpzjn9ze48h8a`
- **Anchor Recipient:** `qor1mhnyn7ddfrhlxlrnxjunydtuauwgumnqy8wpjg`
- **Anchored Memo SHA-256:** `dde649f9ad48eff37c7334b932357cef1c8e6e60c81f82cb6416bb6579e90011`
- **Observed PQC Chain Events:**
  - `pqc_hybrid_verify`: `status = "verified"`, `algorithm_id = "dilithium5"`, `address` matching issuer
  - `pqc_verify`: `key_type = "hybrid"`, `algorithm_id = "dilithium5"`, `hybrid_mode = "required"`, `status = "algorithm_active"`

**Try it directly:**
1. Open the **Verify Proof** section and click **`Inspect Live Testnet Sample`** (labeled **`LIVE TESTNET SAMPLE`**), **or**
2. Visit the shareable URL directly:
   ```text
   /?tx=A02612F4B22557273E3ADB55803D5A06F6403433F50EC4D1E82E143AA0A170C5
   ```
   Invalid `?tx=` values are validated client-side via `normalizeTxHash()` / `parseTxQueryParam()` and rejected before issuing any REST requests.

### 2. Original vs. Modified PDF Tamper Detection Demo
- **Real On-Chain `HASH_MISMATCH` Comparison:** When you verify any local file against an on-chain proof whose `memo.h` differs, QoreProof renders a side-by-side comparison showing **`Anchored On-Chain SHA-256`** (+ anchored recipient) alongside **`Locally Computed SHA-256`** (+ derived anchor address).
- **One-Click Local Tampering Simulation (`LOCAL TAMPERING SIMULATION`):**
  1. Click **`Run Original vs. Tampered Demo`** inside the Verify screen.
  2. QoreProof fetches the fictional public fixture [public/sample-qoreproof-demo.pdf](public/sample-qoreproof-demo.pdf) (`724` bytes, `Document ID: QP-DEMO-2026-001`), computes its browser `SHA-256` (`ca25c1ec…f5d46cb5`), and verifies the unmodified copy matches the baseline reference (`ORIGINAL DOCUMENT MATCH`).
  3. `createModifiedCopyBytes()` flips **1 byte** in memory (`byte ^ 0x01`, keeping the exact `724`-byte size), hashes the modified copy, and demonstrates `HASH_MISMATCH` side-by-side.
  4. This simulation runs strictly locally in memory—no blockchain responses are fabricated and no tampered file is submitted on-chain.

*(Note: No static screenshot files are bundled in the repository; all interactive states can be inspected live via `npm run dev` using the steps above.)*

---

## Installation & Local Development

### Prerequisites
- **Node.js >= 20** and **npm** (dependencies locked via `package-lock.json`)
- **QoreX browser extension** (optional; required only when registering/broadcasting new proofs, not for read-only verification or sample inspection)

### Install & Start
```sh
npm install
cp .env.example .env
npm run dev
```
Open `http://localhost:5173` (or test direct-link verification at `http://localhost:5173/?tx=A02612F4B22557273E3ADB55803D5A06F6403433F50EC4D1E82E143AA0A170C5`).

### Build & Verification Commands
```sh
npm run typecheck   # TypeScript strict check (tsc --noEmit)
npm test            # Bundles & runs all 3 suites via esbuild + node --test (50 tests)
npm run build       # Runs tsc --noEmit && vite build -> dist/
```

---

## Environment Variables & Production Configuration

Configure `.env` locally (only `VITE_`-prefixed variables are exposed to browser code):

| Variable | Purpose | Default in `.env.example` |
| --- | --- | --- |
| `VITE_QORE_REST_URL` | Cosmos/QoreChain REST base URL used by the browser | `/lcd` (proxied in Vite dev/preview) |
| `QORE_REST_PROXY_TARGET` | Server-side upstream for the Vite `/lcd` proxy | `https://api-testnet.qore.host` |
| `VITE_QORE_EVM_RPC_URL` | Diana Testnet EVM JSON-RPC endpoint | `https://evm-testnet.qore.host` |

### Production `/lcd` Reverse Proxy Requirement
The public Diana Testnet REST API (`https://api-testnet.qore.host`) does not send CORS headers for arbitrary browser origins. `vite.config.ts` forwards `/lcd/*` -> `QORE_REST_PROXY_TARGET` only during `npm run dev` and `npm run preview`, **not** when serving static files from `dist/`.

For production hosting, either:
1. Configure a reverse proxy / rewrite rule in front of `dist/` forwarding `/lcd/*` (stripping the `/lcd` prefix) to `https://api-testnet.qore.host`, **or**
2. Set `VITE_QORE_REST_URL` at build time to a CORS-enabled Diana Testnet REST endpoint.

---

## Credits, AI Usage & License

- **Ecosystem SDKs & Network:** Built on **QoreChain Diana Testnet** using `@qorechain/sdk`, `@qorechain/qorex-types`, and the **QoreX** wallet specification.
- **AI Assistance Disclosure:** See [AI_USAGE.md](AI_USAGE.md) for a transparent summary of AI-assisted development vs. manual developer review and verification.
- **License:** Licensed under the [MIT License](LICENSE) (`Copyright (c) 2026 Prince`).

---

## Scope & Known Limitations

- **Offline unit tests (`npm test`):** `tests/documentHash.test.ts` (6 tests), `tests/qorexWallet.test.ts` (12 tests), and `tests/proofRegistry.test.ts` (32 tests) use deterministic unit fixtures and mocked SDK/provider dependencies. Live QoreX extension transaction signing requires interactive browser execution.
- **No external `AbortSignal` in `@qorechain/sdk` REST helpers:** `fetchAdvisoryAnchorFee()` enforces a `4_000 ms` timeout race and React components guard stale updates via `requestSeqRef` / cancellation flags, while underlying fetch promises complete asynchronously.
- **Native provider introspection limitations:** `QorexNativeProvider` exposes `enable("qorechain-diana")` and `signAndBroadcast({ chainId })` without a native `getChainId()` query; network enforcement relies on `nativeChainRequested === "qorechain-diana"` and passing `chainId: "qorechain-diana"` to `qorexSignAndBroadcast()`.
- **Retained starter diagnostics (`src/App.tsx`):** The **Wallet & Diagnostics** view retains the starter manual address balance query and `qor_getTokenomicsOverview` button (public Diana Testnet endpoints may not expose `qor_*` JSON-RPC methods).
