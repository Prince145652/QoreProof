import { createClient, type QoreChainClient } from "@qorechain/sdk";
import {
  QORECHAIN_TESTNET_CHAIN_ID,
  QORECHAIN_TESTNET_EVM_CHAIN_ID,
} from "@qorechain/qorex-types";

export const DIANA_NATIVE_CHAIN_ID = QORECHAIN_TESTNET_CHAIN_ID;
export const DIANA_EVM_CHAIN_ID = QORECHAIN_TESTNET_EVM_CHAIN_ID;
export const DIANA_EVM_CHAIN_ID_HEX = `0x${DIANA_EVM_CHAIN_ID.toString(16)}`;

// Endpoints come from Vite env vars (VITE_-prefixed). REST defaults to `/lcd`
// (proxied by Vite to avoid CORS); omitted overrides fall back to the SDK's
// Diana Testnet (`network: "testnet"`) preset.
export const REST_URL = import.meta.env.VITE_QORE_REST_URL?.trim() || "/lcd";
const EVM_RPC_URL = import.meta.env.VITE_QORE_EVM_RPC_URL?.trim();

let sharedClient: QoreChainClient | null = null;

/**
 * Returns the shared Diana Testnet QoreChain SDK client.
 */
export function getQoreClient(): QoreChainClient {
  if (!sharedClient) {
    sharedClient = createClient({
      network: "testnet",
      endpoints: {
        rest: REST_URL,
        ...(EVM_RPC_URL ? { evmRpc: EVM_RPC_URL } : {}),
      },
    });
  }
  return sharedClient;
}
