# QoreProof — Diana Testnet Document Notary

QoreProof is a Vite + React + TypeScript document notary application built on **QoreChain Diana Testnet** (`qorechain-diana`, EVM chain ID `9800` / `0x2648`) using `@qorechain/sdk` and `@qorechain/qorex-types`.

Documents are hashed locally in the browser using Web Crypto `SHA-256`—file contents never leave the user's device—and anchored on-chain via **QoreX** native `signAndBroadcast` transactions with transparent pre-broadcast checks and independent on-chain verification.

---

## Architecture Overview

| Layer | File(s) | Responsibility |
| --- | --- | --- |
| Local Hashing & Memo Encoding | `src/lib/documentHash.ts` | Web Crypto `SHA-256` hashing (100 MiB browser cap), deterministic `qor1…` anchor address derivation, and strict 256-byte UTF-8 v1 JSON memo encoding/parsing |
| QoreX Wallet Session | `src/lib/qorexWallet.ts`, `src/context/WalletContext.tsx`, `src/hooks/useWallet.ts`, `src/components/WalletBar.tsx` | Passive QoreX discovery (native + EIP-6963), `qorechain-diana` / EVM `9800` status reporting, PQC account key lookup, and event subscriptions |
| On-Chain Anchor & Verifier | `src/lib/proofRegistry.ts` | Independent `uqor` balance preflight, bounded advisory fee lookup, `anchorDocumentProof()`, post-inclusion `waitForTx` + `evaluateOnChainProofTx()`, paginated `verifyProofByDocument()`, `verifyProofByTxHash()`, and `fetchProofsByIssuerPaginated()` |
| UI Components | `src/components/RegisterProofCard.tsx`, `src/components/VerifyProofCard.tsx`, `src/components/ProofHistoryList.tsx`, `src/App.tsx` | Local file selection, pre-broadcast transaction/balance/advisory-fee preview, verification badge rendering, and issuer proof history |

---

## Security & Verification Design

### 1. Local Document Hashing
- Computes `SHA-256` in browser memory via `crypto.subtle.digest` (`MAX_DOCUMENT_BYTES = 100 MiB`).
- Derives the deterministic anchor recipient (`qor1…`) using the first 20 bytes of the SHA-256 digest (`bytesToBech32(digestBytes.slice(0, 20), "qor")`).
- Encodes compact v1 memo JSON (`{ v: 1, h, s, t, n? }`) strictly within `MAX_MEMO_UTF8_BYTES = 256`. Filenames are **excluded by default** (`includeFileName = false`) because on-chain memos are permanently public; control characters are stripped and long filenames are safely truncated at UTF-8 code-point boundaries.

### 2. QoreX Wallet Integration
- Uses `@qorechain/qorex-types` passive discovery (`getQorexNative`, `discoverQorexEip1193`) with no approval prompts on mount and no fallback to `window.ethereum`.
- Keeps **Cosmos native** (`qorechain-diana`) and **EVM** (`9800` / `0x2648`) lanes independent: an unavailable or different-network EVM state does not block native Diana Testnet proof anchoring, and an EVM connection failure does not abort a valid native Diana connection.
- Never silently auto-switches networks and never stores or accesses private keys, seed phrases, or PQC secret material.

### 3. PQC Signing & On-Chain Evidence
- Delegated signing goes exclusively through QoreX `qorexSignAndBroadcast({ chainId: "qorechain-diana", ... })` (QoreX handles hybrid **ML-DSA-87** signing internally when configured).
- QoreProof **never** infers PQC status from wallet capability flags; `inspectPqcExtension()` inspects the actual on-chain `tx.body.extension_options` for `/qorechain.pqc.v1.PQCHybridSignature` with a non-empty signature string (`present`, `absent`, or `unknown`).

### 4. Diana Testnet Anchoring & Preflight Safety
- **Anchor transaction:** Cosmos `MsgSend` transferring `1 uqor` (`0.000001 QOR`) to the hash-derived `qor1…` anchor address with the v1 SHA-256 memo and `gasLimit: 300000` hint.
- **Mandatory balance preflight (`checkPreBroadcastBalance`):**
  - Verifies confirmed native balance `>= 1 uqor` via `/cosmos/bank/v1beta1/balances/{addr}/by_denom`.
  - Unavailable, timed-out, HTTP-error, or malformed balance responses **block** signing/broadcasting (`sufficient = false`) with safe retryable errors.
  - Active-sender matching (`balanceCheck.senderAddress === activeSenderAddress`) prevents stale balance reuse across account switches.
  - `anchorDocumentProof()` always performs a fresh live balance recheck immediately before `qorexSignAndBroadcast()`.
- **Decoupled advisory fee estimate (`fetchAdvisoryAnchorFee`):**
  - Queries `recommendedGasPriceUqor` + `calculateFee` independently with a bounded `4_000 ms` timeout (`ADVISORY_FEE_TIMEOUT_MS`).
  - Hanging or failing fee estimation never delays or blocks a confirmed `>= 1 uqor` balance and never invents a fallback fee—displaying `"Exact fee unknown — QoreX will determine the final fee."` when unavailable. QoreX determines the final fee internally inside its approval prompt.
- **Honest confirmation & pagination:**
  - `anchorDocumentProof()` only reports `VERIFIED` after on-chain inclusion validation passes; `QoreTxError` failures throw `BROADCAST_FAILED`, while inclusion timeouts report `PENDING_CONFIRMATION`.
  - Document-only search (`verifyProofByDocument`) and issuer history (`fetchProofsByIssuerPaginated`) paginate up to `MAX_SEARCH_PAGES = 100` pages (`pageLimit <= 100`), deduplicate mixed-case `txhash` values, and report `INCOMPLETE` (or incomplete warning) rather than false `NOT_FOUND` when pagination stops early.

---

## Setup & Local Development

### Prerequisites
- **Node.js >= 20** and **npm** (locked via `package-lock.json`)
- **QoreX browser extension** (for interactive proof registration)

### Install & Run
```sh
npm install
cp .env.example .env
npm run dev
```
Open `http://localhost:5173`.

### Environment Configuration
Configure variables in `.env` (Vite exposes only `VITE_`-prefixed variables to browser code):

| Variable | Purpose | Default in `.env.example` |
| --- | --- | --- |
| `VITE_QORE_REST_URL` | Cosmos/QoreChain REST base URL used in the browser | `/lcd` (proxied in dev/preview) |
| `QORE_REST_PROXY_TARGET` | Server-side target for Vite `/lcd` proxy | `https://api-testnet.qore.host` |
| `VITE_QORE_EVM_RPC_URL` | Diana Testnet EVM JSON-RPC endpoint | `https://evm-testnet.qore.host` |

### Production `/lcd` Reverse Proxy Requirement
The public Diana Testnet REST API (`https://api-testnet.qore.host`) does not send CORS headers for browser origins. `vite.config.ts` forwards `/lcd/*` -> `QORE_REST_PROXY_TARGET` during `npm run dev` and `npm run preview`, **not** when serving the static `dist/` folder directly.

In production, either:
1. Place a reverse proxy in front of `dist/` forwarding `/lcd/*` (stripping the `/lcd` prefix) to `https://api-testnet.qore.host`, **or**
2. Set `VITE_QORE_REST_URL` at build time to a CORS-enabled Diana Testnet REST endpoint.

---

## Scripts & Verification Commands

```sh
npm run typecheck   # TypeScript strict check (tsc --noEmit)
npm test            # Bundles & runs all 3 unit test suites via esbuild + node --test
npm run build       # Runs tsc --noEmit && vite build -> dist/
```

---

## Scope & Known Limitations

- **Offline mocked test suite:** `npm test` exercises hashing (`tests/documentHash.test.ts`), wallet session state (`tests/qorexWallet.test.ts`), and proof registry / preflight logic (`tests/proofRegistry.test.ts`) using mocked SDK/provider dependencies. Live end-to-end signing with the QoreX browser extension on Diana Testnet requires manual browser testing and has not been automated.
- **No external `AbortSignal` in SDK REST calls:** `@qorechain/sdk` REST helpers (`getBalance`, `recommendedGasPriceUqor`) do not accept an `AbortSignal`. `fetchAdvisoryAnchorFee()` enforces a bounded `4_000 ms` promise race and React `useEffect` hooks guard stale updates on unmount/account change, though an in-flight socket completes asynchronously.
- **Native provider chain introspection:** `QorexNativeProvider` in `@qorechain/qorex-types` exposes `enable("qorechain-diana")` and `signAndBroadcast({ chainId })` but no read-only native `getChainId()` query; native chain enforcement relies on `nativeChainRequested === "qorechain-diana"` plus passing `chainId: "qorechain-diana"` to `qorexSignAndBroadcast()`.
- **Native session persistence without `listAccounts`:** When QoreX does not declare the `listAccounts` capability, passive `window.focus` preserves an already-verified native Diana `qorAddress` while the native provider remains present. Explicit manual `Refresh` without `listAccounts` clears the unverified cached address until re-authorized, and genuine native provider removal or failed keystore revalidation clears the cached address.
- **Starter dashboard widgets (`src/App.tsx`):** The bottom manual address balance lookup and `qor_getTokenomicsOverview` button are retained from the starter scaffold; public Diana Testnet RPC endpoints do not expose the `qor_*` namespace.
