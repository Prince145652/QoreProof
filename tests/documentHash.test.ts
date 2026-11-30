import assert from "node:assert/strict";
import test from "node:test";

import { isValidBech32 } from "@qorechain/sdk";

import {
  deriveProofAnchorAddress,
  DocumentHashError,
  encodeProofMemo,
  hashDocumentBytes,
  hashDocumentFile,
  MAX_DOCUMENT_BYTES,
  MAX_MEMO_UTF8_BYTES,
  parseProofMemo,
  utf8ByteLength,
} from "../src/lib/documentHash.js";

test("hashDocumentBytes matches standard SHA-256 test vectors and derives valid qor1 anchor address", async () => {
  const abc = new TextEncoder().encode("abc");
  const result = await hashDocumentBytes(abc);

  assert.equal(
    result.sha256Hex,
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(result.digestBytes.length, 32);
  assert.equal(isValidBech32(result.anchorAddress, "qor"), true);

  // Same digest always yields the exact same deterministic anchor address.
  assert.equal(
    deriveProofAnchorAddress(result.sha256Hex),
    result.anchorAddress,
  );
});

test("hashDocumentFile hashes File locally and enforces MAX_DOCUMENT_BYTES", async () => {
  const file = new File(["hello qoreproof"], "sample.txt", {
    type: "text/plain",
  });
  const res = await hashDocumentFile(file, 1764480000);
  assert.equal(res.fileName, "sample.txt");
  assert.equal(res.fileSize, 15);
  assert.equal(res.computedAtSec, 1764480000);
  assert.equal(res.sha256Hex.length, 64);

  const oversized = {
    name: "huge.bin",
    size: MAX_DOCUMENT_BYTES + 1,
    arrayBuffer: async () => new ArrayBuffer(0),
  } as unknown as File;

  await assert.rejects(
    () => hashDocumentFile(oversized),
    (err: unknown) =>
      err instanceof DocumentHashError && err.code === "FILE_TOO_LARGE",
  );
});

test("encodeProofMemo excludes filename by default and enforces 256-byte UTF-8 limit safely", () => {
  const sha256Hex =
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

  const defaultEncoded = encodeProofMemo({
    sha256Hex,
    fileSize: 1024,
    timestampSec: 1764480000,
    fileName: "secret-payroll.pdf",
  });
  assert.equal(defaultEncoded.payload.n, undefined);
  assert.equal(defaultEncoded.byteLength <= MAX_MEMO_UTF8_BYTES, true);
  assert.deepEqual(parseProofMemo(defaultEncoded.memo), defaultEncoded.payload);

  // Long multi-byte filename must truncate cleanly on codepoint boundaries <= 256 UTF-8 bytes.
  const longUnicodeName = `${"📄🔐".repeat(80)}.pdf`;
  const withName = encodeProofMemo({
    sha256Hex,
    fileSize: 2048,
    timestampSec: 1764480000,
    fileName: longUnicodeName,
    includeFileName: true,
  });

  assert.equal(withName.fileNameTruncated, true);
  assert.equal(utf8ByteLength(withName.memo) <= MAX_MEMO_UTF8_BYTES, true);
  const parsed = parseProofMemo(withName.memo);
  assert.ok(parsed);
  assert.equal(parsed.h, sha256Hex);
  assert.ok(parsed.n && parsed.n.length > 0);
  // Ensure no unpaired UTF-16 surrogates from splitting multi-byte emoji.
  assert.equal(parsed.n.includes("\uFFFD"), false);
});

test("parseProofMemo rejects invalid hashes, versions, non-JSON, and oversized memos", () => {
  const validHex =
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

  assert.equal(parseProofMemo("not-json"), null);
  assert.equal(parseProofMemo('{"v":2,"h":"' + validHex + '","s":1,"t":1}'), null);
  assert.equal(parseProofMemo('{"v":1,"h":"short","s":1,"t":1}'), null);
  assert.equal(
    parseProofMemo('{"v":1,"h":"' + validHex.toUpperCase() + '","s":1,"t":1}'),
    null,
  );
  assert.equal(parseProofMemo('{"v":1,"h":"' + validHex + '","s":-1,"t":1}'), null);
  assert.equal(parseProofMemo('{"v":1,"h":"' + validHex + '","s":1,"t":0}'), null);

  const oversized = JSON.stringify({
    v: 1,
    h: validHex,
    s: 1,
    t: 1,
    n: "a".repeat(250),
  });
  assert.equal(utf8ByteLength(oversized) > MAX_MEMO_UTF8_BYTES, true);
  assert.equal(parseProofMemo(oversized), null);
});
