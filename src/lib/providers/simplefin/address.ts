/**
 * The only addresses the SimpleFIN adapter contacts (plain module). A setup token is an address in disguise, typed by any
 * member, and the server posts to it: it must be SimpleFIN's own, over https on the usual port, and so must the access address
 * it answers with. The name is checked, not what it resolves to: SimpleFIN's domain is theirs.
 */
export function isSimplefinUrl(raw: string | URL): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || (url.port && url.port !== "443")) return false;
  const host = url.hostname.toLowerCase();
  return host === "simplefin.org" || host.endsWith(".simplefin.org");
}
