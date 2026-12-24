/**
 * Passkeys (WebAuthn) through SimpleWebAuthn: the options a browser needs and the checks on what it
 * sends back. Server code only (it never reaches the browser), and no database or cookies here: the
 * actions in `actions/passkeys.ts` do those. Every check requires user verification (the device's
 * fingerprint, face or PIN), which is why a passkey sign-in needs no authenticator code.
 */
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import type { RelyingParty } from "./passkey-rules";

export const RP_NAME = "Wyvern Money";
const TIMEOUT_MS = 120_000;
const TRANSPORTS = new Set<string>(["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"]);

/** A person's WebAuthn user handle: the 16 bytes of their id (random, nothing personal). */
export function userHandle(userId: string): Uint8Array<ArrayBuffer> {
  const hex = userId.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error("not a uuid");
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const transportsOf = (list: string[]) => list.filter((t) => TRANSPORTS.has(t)) as AuthenticatorTransport[];

/** What the browser needs to make a passkey: one that the device keeps (discoverable) and unlocks itself. */
export async function addPasskeyOptions(input: {
  user: { id: string; email: string; displayName: string };
  rp: RelyingParty;
  existing: { credentialId: string; transports: string[] }[];
}): Promise<PublicKeyCredentialCreationOptionsJSON> {
  return generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: input.rp.rpId,
    userID: userHandle(input.user.id),
    userName: input.user.email,
    userDisplayName: input.user.displayName,
    attestationType: "none",
    timeout: TIMEOUT_MS,
    excludeCredentials: input.existing.map((c) => ({ id: c.credentialId, transports: transportsOf(c.transports) })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
}

export interface NewPasskey {
  credentialId: string;
  /** COSE public key, base64url. */
  publicKey: string;
  counter: number;
  transports: string[];
  backedUp: boolean;
}

/** The new passkey when the browser's answer checks out for this challenge, origin and host; else null. */
export async function checkNewPasskey(input: { response: RegistrationResponseJSON; challenge: string; rp: RelyingParty }): Promise<NewPasskey | null> {
  try {
    const v = await verifyRegistrationResponse({
      response: input.response,
      expectedChallenge: input.challenge,
      expectedOrigin: input.rp.origin,
      expectedRPID: input.rp.rpId,
      requireUserVerification: true,
    });
    if (!v.verified || !v.registrationInfo) return null;
    const { credential, credentialBackedUp } = v.registrationInfo;
    if (credential.id.length > 1400) return null;
    return {
      credentialId: credential.id,
      publicKey: isoBase64URL.fromBuffer(credential.publicKey),
      counter: credential.counter,
      transports: transportsOf(input.response.response.transports ?? []),
      backedUp: credentialBackedUp,
    };
  } catch (err) {
    console.warn("[passkeys] add refused:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** What the browser needs to sign in: any passkey this host has on the device (no name typed first). */
export async function signInOptions(rp: RelyingParty): Promise<PublicKeyCredentialRequestOptionsJSON> {
  return generateAuthenticationOptions({ rpID: rp.rpId, userVerification: "required", timeout: TIMEOUT_MS, allowCredentials: [] });
}

export interface StoredPasskey {
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string[];
  rpId: string;
  userId: string;
}

/** The new signature counter when the answer is this passkey's, on its own host, for this challenge; else null. */
export async function checkPasskeySignIn(input: {
  response: AuthenticationResponseJSON;
  challenge: string;
  rp: RelyingParty;
  stored: StoredPasskey;
}): Promise<{ counter: number } | null> {
  const { response, stored, rp } = input;
  if (stored.rpId !== rp.rpId || response.id !== stored.credentialId) return null;
  // A discoverable passkey says whose it is: it must be the person it was made for.
  const handle = response.response.userHandle;
  if (handle && handle !== isoBase64URL.fromBuffer(userHandle(stored.userId))) return null;
  try {
    const v = await verifyAuthenticationResponse({
      response,
      expectedChallenge: input.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpId,
      credential: {
        id: stored.credentialId,
        publicKey: isoBase64URL.toBuffer(stored.publicKey),
        counter: stored.counter,
        transports: transportsOf(stored.transports),
      },
      requireUserVerification: true,
    });
    return v.verified ? { counter: v.authenticationInfo.newCounter } : null;
  } catch (err) {
    console.warn("[passkeys] sign-in refused:", err instanceof Error ? err.message : err);
    return null;
  }
}
