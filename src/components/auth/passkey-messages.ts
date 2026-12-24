/** What to say when the browser's passkey prompt ends without one (plain, browser only). */
export function passkeyPromptError(err: unknown, adding: boolean): string {
  const name = err instanceof Error ? err.name : "";
  const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
  if (code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED" || name === "InvalidStateError") {
    return "This device already has a passkey for your account on this address.";
  }
  if (name === "NotAllowedError" || code === "ERROR_CEREMONY_ABORTED") {
    return adding ? "Cancelled, or the device didn't answer in time." : "Cancelled, or no passkey for this address was chosen.";
  }
  if (code === "ERROR_INVALID_DOMAIN" || code === "ERROR_INVALID_RP_ID" || name === "SecurityError") {
    return "Passkeys work only on the secure (https) address.";
  }
  return adding ? "The device couldn't make a passkey." : "The device couldn't use a passkey.";
}

/** Subscribing to nothing: for `useSyncExternalStore` values read once in the browser. */
export const noSubscription = () => () => {};
