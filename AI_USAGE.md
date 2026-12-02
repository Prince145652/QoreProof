# AI Usage Disclosure — QoreProof

This file transparently documents how AI-assisted development was used while building **QoreProof** for the QoreChain Developer Fest (**Quantum Pass** track).

---

## Summary of AI-Assisted Work

An AI coding assistant was used as a pair-programming and code-review tool across planning, TypeScript/React implementation, automated test authoring, and documentation drafting:

- **Core Architecture & Safety Helpers (`src/lib/`):**
  - Scaffolding and refining browser-side Web Crypto SHA-256 hashing (`documentHash.ts`), deterministic `qor1…` anchor derivation, and 256-byte UTF-8 v1 memo encoding/validation.
  - Implementing QoreX passive wallet discovery state management (`qorexWallet.ts`, `WalletContext.tsx`), balance preflight & bounded fee lookups, `pqc_hybrid_verify` / `pqc_verify` ABCI event parsing, `?tx=` query parsing/validation, and clipboard fallback handling (`shareLink.ts`).
- **UI Components & Styling (`src/components/`, `src/styles/`):**
  - Structuring `RegisterProofCard.tsx`, `VerifyProofCard.tsx`, `ProofHistoryList.tsx`, `WalletBar.tsx`, and responsive styling in `dashboard.css` (including mobile layout hardening and side-by-side SHA-256 comparison UI).
- **Automated Tests & Documentation (`tests/`, `README.md`, `AI_USAGE.md`):**
  - Drafting unit tests across `tests/documentHash.test.ts`, `tests/qorexWallet.test.ts`, and `tests/proofRegistry.test.ts` (50 tests total).
  - Organizing technical documentation and setup instructions in `README.md`.

---

## Manual Developer Ownership, Review & Verification

All project goals, security boundaries, live chain operations, and release approvals were directed and verified manually by the repository owner:

- **Live On-Chain Anchoring & Testnet Evidence:**
  - The developer manually executed the QoreX wallet transaction on QoreChain Diana Testnet (`tx A02612F4B22557273E3ADB55803D5A06F6403433F50EC4D1E82E143AA0A170C5`, block height `11037575`) and independently verified live chain outputs. No wallet keys, mnemonics, or signing secrets were shared with or accessed by AI tools.
- **Checkpoint Approvals & Diff Audits:**
  - Every milestone was gated on explicit review and security audits: strict separation between `extension_options` envelope presence (`pqcEvidenceStatus`) and validator-emitted `pqc_hybrid_verify` events (`pqcVerifyEvent`), strict separation between tx-only checks (`ON-CHAIN RECORD VERIFIED`) and file integrity (`VERIFIED ON DIANA TESTNET`), and local git/remote configuration before committing or pushing.
- **Privacy & Asset Controls:**
  - Excluded personal documents from the repository and introduced the synthetic, non-sensitive fixture (`public/sample-qoreproof-demo.pdf`) exclusively for local tampering demonstrations.
- **Build & Test Verification:**
  - Confirmed `npm run typecheck`, `npm test`, and `npm run build` outputs directly after changes.
