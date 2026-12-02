import { buildShareableTxUrl } from "./proofRegistry.js";

export interface CopyShareLinkResult {
  url: string;
  copied: boolean;
}

function tryExecCommandCopy(text: string): boolean {
  if (typeof document === "undefined" || !document.body) {
    return false;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "-9999px";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

export interface CopyShareLinkDeps {
  writeText?: (text: string) => Promise<void>;
  execCopy?: (text: string) => boolean;
  origin?: string;
}

/**
 * Copies a shareable `/?tx=<NORMALIZED_TX_HASH>` link using the current browser origin.
 * Falls back to `document.execCommand("copy")` when Clipboard API is unavailable or
 * blocked, and always returns the validated URL so callers can display a manual fallback.
 */
export async function copyTxShareLink(
  txHash: string,
  deps?: CopyShareLinkDeps,
): Promise<CopyShareLinkResult> {
  const origin =
    deps?.origin ??
    (typeof window !== "undefined" ? window.location.origin : "http://localhost");
  const url = buildShareableTxUrl(txHash, origin);

  const writeText =
    deps?.writeText ??
    (typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
      ? (text: string) => navigator.clipboard.writeText(text)
      : undefined);

  if (writeText) {
    try {
      await writeText(url);
      return { url, copied: true };
    } catch {
      // Fall through to legacy selection copy on restricted/mobile browsers.
    }
  }

  const execCopy = deps?.execCopy ?? tryExecCommandCopy;
  return {
    url,
    copied: execCopy(url),
  };
}
