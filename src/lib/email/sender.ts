/**
 * Is an email really from the bank it claims (plain module, pure)? Anyone can write "From:
 * alerts@bank.com", so an alert counts only when the mailbox's own server vouches for it: the
 * topmost `Authentication-Results` header is the one the receiving server added (anything below it
 * came with the message and could be forged), and it must show DMARC passing for the From domain, or
 * a passing DKIM signature of an allowed domain. Gmail forwarding keeps the bank's signature
 * intact, so a forwarded alert still passes in the alerts inbox.
 */

export interface MailHeader {
  key: string;
  value: string;
}

export type SenderCheck = { ok: true } | { ok: false; reason: string };

/** `domain` is `allowed` or one of its subdomains. */
export function domainMatches(domain: string, allowed: readonly string[]): boolean {
  const d = domain.toLowerCase().replace(/\.$/, "");
  return allowed.some((a) => d === a || d.endsWith(`.${a}`));
}

export function domainOf(address: string | null | undefined): string | null {
  const m = /@([a-z0-9.-]+\.[a-z]{2,})\s*>?\s*$/i.exec(address ?? "");
  return m ? m[1].toLowerCase() : null;
}

interface AuthResult {
  method: string;
  result: string;
  props: Record<string, string>;
}

/**
 * The header cut at its semicolons, comments left out (they nest) and quoted text kept whole. Null when it doesn't read as one a
 * mail server writes: it repeats what the sender said ("smtp.mailfrom=", "domain of …"), and a made-up address with quotes,
 * brackets and semicolons in it would otherwise add results of its own.
 */
function sectionsOf(value: string): string[] | null {
  const out = [""];
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === "\\" && (depth || quoted)) i++;
    else if (depth) {
      if (c === '"') return null;
      if (c === "(") depth++;
      if (c === ")") depth--;
    } else if (c === '"') {
      quoted = !quoted;
      out[out.length - 1] += c;
    } else if (quoted) out[out.length - 1] += /\s/.test(c) ? "_" : c; // A space in it separates nothing.
    else if (c === "(") {
      depth++;
      out[out.length - 1] += " ";
    } else if (c === ")") return null;
    else if (c === ";") out.push("");
    else out[out.length - 1] += c;
  }
  return depth || quoted ? null : out;
}

/** `dkim=pass header.i=@x.com header.s=s1; dmarc=pass (p=REJECT) header.from=x.com` → results (null: not such a header). */
export function parseAuthResults(value: string): { authServId: string; results: AuthResult[] } | null {
  const sections = sectionsOf(value)?.map((t) => t.replace(/\s+/g, " ").replace(/ ?= ?/g, "=").trim().toLowerCase());
  if (!sections) return null;
  const results = sections.slice(1).flatMap((section): AuthResult[] => {
    const [first, ...rest] = section.split(" ").map((word) => {
      const at = word.indexOf("=");
      return at < 0 ? [word, ""] : [word.slice(0, at), word.slice(at + 1).replace(/^"([^"]*)"$/, "$1")];
    });
    return first[1] ? [{ method: first[0], result: first[1], props: Object.fromEntries(rest.filter(([key]) => key.includes(".")).reverse()) }] : [];
  });
  return { authServId: sections[0].split(" ")[0], results };
}

export function checkSender(headers: readonly MailHeader[], fromDomain: string | null, allowed: readonly string[]): SenderCheck {
  if (!fromDomain || !domainMatches(fromDomain, allowed)) return { ok: false, reason: "Not from the bank's own address." };
  const top = headers.find((h) => h.key.toLowerCase() === "authentication-results");
  if (!top) return { ok: false, reason: "The inbox added no sender check to this email." };
  const results = parseAuthResults(top.value)?.results ?? [];
  const failed: SenderCheck = { ok: false, reason: "The bank's signature didn't check out." };
  // One verdict on the From domain: a failed one settles it, and a second one isn't the server's.
  const verdicts = results.filter((r) => r.method === "dmarc");
  if (verdicts.length > 1 || verdicts[0]?.result === "fail") return failed;
  const dmarc = results.some((r) => r.method === "dmarc" && r.result === "pass" && r.props["header.from"] === fromDomain);
  const dkim = results.some((r) => {
    if (r.method !== "dkim" || r.result !== "pass") return false;
    const d = r.props["header.d"] ?? domainOf(r.props["header.i"]) ?? r.props["header.i"]?.replace(/^@/, "");
    return !!d && domainMatches(d, allowed);
  });
  return dmarc || dkim ? { ok: true } : failed;
}
