/**
 * Which push endpoints the server will post to (plain module). An endpoint comes from the browser, so it
 * could name any address, this server's own network included: only the push services browsers use are
 * accepted, over https on the standard port. A name is checked rather than an address, so a name that
 * resolves somewhere private can't slip through.
 */

/** Chrome, Edge (Chromium), Brave, Opera, Samsung Internet: FCM. Firefox: Mozilla. Safari: Apple. Edge on Windows: WNS. */
const PUSH_HOSTS = ["fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];
const PUSH_HOST_SUFFIXES = [".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com"];

export const UNKNOWN_PUSH_SERVICE = "This browser's push service isn't one Wyvern Money sends to (Chrome, Edge, Firefox and Safari's are).";

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length);
}

/** The subscription has ended for good: the push service says so. */
export const pushEnded = (status: number | undefined): boolean => status === 404 || status === 410;

/**
 * Whether a failed push says something about the device. No answer at all is this server's connection; 5xx, 408 and 429 are
 * the push service's; 413 is the message. Only the other refusals (a wrong key, a request it won't take) are the device's.
 */
export function refusesDevice(status: number | undefined): boolean {
  return status !== undefined && status >= 400 && status < 500 && !pushEnded(status) && status !== 408 && status !== 413 && status !== 429;
}

/** A device is given up on after this many refusals in a row, and only when none got through for this long. */
export const MAX_REFUSALS = 10;
export const REFUSED_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Whether to give up on a device refused again, `refusals` times in a row by now. `worked` = its last delivery, or when
 * it was last registered. The week matters when it is the server that is wrong (a clock that is off is refused everywhere):
 * a busy afternoon must not unregister every phone.
 */
export const giveUpOnDevice = (refusals: number, worked: Date, now: Date): boolean =>
  refusals >= MAX_REFUSALS && now.getTime() - worked.getTime() >= REFUSED_FOR_MS;

/** What a failed push is called on the page and in `push_subscriptions.last_error`: never the service's own text. */
export function pushFailureText(status: number | undefined): string {
  if (status === undefined) return "Couldn't reach the push service.";
  if (status === 404 || status === 410) return "This device's subscription has ended.";
  if (status === 401 || status === 403) return "The push service didn't accept this server's keys.";
  if (status === 413) return "The message was too large for the push service.";
  if (status === 429) return "The push service asked to wait before sending more.";
  if (status >= 500) return "The push service is unavailable right now.";
  if (status >= 400) return "The push service refused the message.";
  return `The push service answered HTTP ${status}.`;
}
