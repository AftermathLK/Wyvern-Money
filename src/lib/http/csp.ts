/**
 * The Content Security Policy of every page (plain module; `proxy.ts` sends it): what a page may run and load, so that text
 * which slipped into a page as code still wouldn't run, and a script couldn't quietly fetch from or send to another server.
 * - Scripts: this server's own files and Plaid's one script; inside a page only those carrying this request's nonce. Next puts it on
 *   its own scripts, `layout.tsx` hands it to the theme script. Not `strict-dynamic`, which Next's guide suggests: it would let a
 *   script add inline ones without a nonce. Files people upload are never served as a script (`storedFileHeaders`).
 *   `wasm-unsafe-eval` lets the barcode reader compile its WebAssembly, and allows no script.
 * - Styles may be inline: React writes `style` attributes, and the toast and dialog libraries add style elements.
 * - Everything else comes from this server, except Plaid's window and its two API servers.
 * No `upgrade-insecure-requests`: the app also runs on plain http at home, where it would break every page.
 */
export const NONCE_HEADER = "x-nonce";
export const CSP_HEADER = "Content-Security-Policy";

/** Loaded when someone links a bank (`plaid-connect.tsx`). */
export const PLAID_SCRIPT = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";
const PLAID_FRAME = "https://cdn.plaid.com";
const PLAID_API = ["https://production.plaid.com", "https://sandbox.plaid.com"];

export function contentSecurityPolicy(nonce: string, dev = false): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // The dev server's React rebuilds server errors with eval.
    "script-src": ["'self'", `'nonce-${nonce}'`, "'wasm-unsafe-eval'", PLAID_SCRIPT, ...(dev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    // data: the 2FA QR code; blob: a photo picked on this device, shown before it is sent.
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'"],
    "connect-src": ["'self'", ...PLAID_API],
    "worker-src": ["'self'"],
    "frame-src": [PLAID_FRAME],
    "object-src": ["'none'"],
    "base-uri": ["'none'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

/** For a page that is a plain file in `public/` (the offline page), which `proxy.ts` doesn't see: its own styles and this server's pictures, nothing else. */
export const STATIC_PAGE_POLICY =
  "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
