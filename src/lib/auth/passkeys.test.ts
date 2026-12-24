import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { describe, it } from "node:test";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { isoBase64URL, isoCBOR } from "@simplewebauthn/server/helpers";
import { ChallengeStore, cleanPasskeyName, relyingParty, suggestedPasskeyName, type PendingChallenge } from "./passkey-rules";
import { addPasskeyOptions, checkNewPasskey, checkPasskeySignIn, signInOptions, userHandle, type StoredPasskey } from "./passkeys";

// Refusals are logged for the server's log; keep the test output quiet.
console.warn = () => {};

const RP = { origin: "https://wyvern.example.ts.net:8443", rpId: "wyvern.example.ts.net" };
const ALEX = "6f1c2a52-0d43-4b9a-9a3e-2f5c8f1d7e01";
const JORDAN = "9b2e7c14-3a58-4f06-8c1d-5e7a9b0c2d34";
const FLAGS = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40 };

const b64 = (bytes: Uint8Array | Buffer) => Buffer.from(bytes).toString("base64url");
const sha256 = (data: Uint8Array | string) => new Uint8Array(createHash("sha256").update(data).digest());
const concat = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
const u32 = (n: number) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);

/** A software authenticator: a P-256 key and the bytes a phone or laptop would send (WebAuthn level 2). */
function makeAuthenticator() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const credentialId = new Uint8Array(randomBytes(32));
  const cose = new Map<number, number | Uint8Array>([
    [1, 2], // kty: EC2
    [3, -7], // alg: ES256
    [-1, 1], // crv: P-256
    [-2, new Uint8Array(Buffer.from(jwk.x, "base64url"))],
    [-3, new Uint8Array(Buffer.from(jwk.y, "base64url"))],
  ]);
  return { privateKey, credentialId, id: b64(credentialId), cose };
}
type Authenticator = ReturnType<typeof makeAuthenticator>;

function authData(rpId: string, flags: number, count: number, attested?: Uint8Array) {
  return concat(sha256(rpId), new Uint8Array([flags]), u32(count), attested ?? new Uint8Array());
}

function register(
  a: Authenticator,
  o: { challenge: string; origin?: string; rpId?: string; flags?: number; type?: string },
): RegistrationResponseJSON {
  const clientData = JSON.stringify({ type: o.type ?? "webauthn.create", challenge: o.challenge, origin: o.origin ?? RP.origin, crossOrigin: false });
  const idLen = new Uint8Array([a.credentialId.length >> 8, a.credentialId.length & 255]);
  const attested = concat(new Uint8Array(16), idLen, a.credentialId, isoCBOR.encode(a.cose));
  const flags = o.flags ?? FLAGS.UP | FLAGS.UV | FLAGS.AT;
  const att = isoCBOR.encode(
    new Map<string, string | Uint8Array | Map<number, number>>([
      ["fmt", "none"],
      ["attStmt", new Map<number, number>()],
      ["authData", authData(o.rpId ?? RP.rpId, flags, 0, attested)],
    ]),
  );
  return {
    id: a.id,
    rawId: a.id,
    type: "public-key",
    response: { clientDataJSON: b64(Buffer.from(clientData)), attestationObject: b64(att), transports: ["internal", "hybrid", "carrier-pigeon" as never] },
    clientExtensionResults: {},
    authenticatorAttachment: "platform",
  };
}

function signIn(
  a: Authenticator,
  o: { challenge: string; origin?: string; rpId?: string; flags?: number; count?: number; user?: string | null; key?: KeyObject },
): AuthenticationResponseJSON {
  const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: o.challenge, origin: o.origin ?? RP.origin, crossOrigin: false }));
  const data = authData(o.rpId ?? RP.rpId, o.flags ?? FLAGS.UP | FLAGS.UV, o.count ?? 0);
  const signature = sign("sha256", concat(data, sha256(clientData)), o.key ?? a.privateKey);
  return {
    id: a.id,
    rawId: a.id,
    type: "public-key",
    response: {
      clientDataJSON: b64(clientData),
      authenticatorData: b64(data),
      signature: b64(signature),
      ...(o.user === null ? {} : { userHandle: b64(userHandle(o.user ?? ALEX)) }),
    },
    clientExtensionResults: {},
    authenticatorAttachment: "platform",
  };
}

async function added(a: Authenticator, challenge = "Y2hhbGxlbmdlLWEtYWRk"): Promise<StoredPasskey> {
  const p = await checkNewPasskey({ response: register(a, { challenge }), challenge, rp: RP });
  assert.ok(p);
  return { credentialId: p.credentialId, publicKey: p.publicKey, counter: p.counter, transports: p.transports, rpId: RP.rpId, userId: ALEX };
}

describe("relyingParty", () => {
  it("takes the https address the browser used, port and all, with its host name as the id", () => {
    assert.deepEqual(relyingParty("https://wyvern.example.ts.net:8443", "wyvern.example.ts.net:8443"), RP);
    assert.deepEqual(relyingParty("https://Wyvern.Example.ts.net:8443", "wyvern.example.ts.net:8443"), RP);
    assert.deepEqual(relyingParty("http://localhost:3000", "localhost:3000"), { origin: "http://localhost:3000", rpId: "localhost" });
  });

  it("refuses where browsers don't allow passkeys, and an Origin that isn't the Host", () => {
    assert.equal(relyingParty("http://192.168.1.10:3030", "192.168.1.10:3030"), null);
    assert.equal(relyingParty("https://192.168.1.10:3030", "192.168.1.10:3030"), null);
    assert.equal(relyingParty("http://[::1]:3000", "[::1]:3000"), null);
    assert.equal(relyingParty("http://wyvern.example.ts.net", "wyvern.example.ts.net"), null);
    assert.equal(relyingParty("https://evil.example", "wyvern.example.ts.net:8443"), null);
    assert.equal(relyingParty("https://wyvern.example.ts.net", "wyvern.example.ts.net:8443"), null);
    assert.equal(relyingParty("null", "wyvern.example.ts.net"), null);
    assert.equal(relyingParty(null, "wyvern.example.ts.net"), null);
    assert.equal(relyingParty("https://wyvern.example.ts.net", null), null);
    assert.equal(relyingParty("not a url", "x"), null);
  });
});

describe("passkey names", () => {
  it("suggests the device", () => {
    assert.equal(suggestedPasskeyName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15"), "iPhone");
    assert.equal(suggestedPasskeyName("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131"), "Android");
    assert.equal(suggestedPasskeyName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131"), "Windows");
    assert.equal(suggestedPasskeyName("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) Safari/605"), "Mac");
    assert.equal(suggestedPasskeyName(""), "Passkey");
  });

  it("cleans a typed name", () => {
    assert.equal(cleanPasskeyName("  Alex's   iPhone \n"), "Alex's iPhone");
    assert.equal(cleanPasskeyName("   "), null);
    assert.equal(cleanPasskeyName("x".repeat(60)), "x".repeat(60));
    assert.equal(cleanPasskeyName("x".repeat(61)), null);
  });
});

describe("ChallengeStore", () => {
  const pending = (kind: PendingChallenge["kind"] = "signin"): PendingChallenge => ({ kind, challenge: "c", rp: RP, userId: null, sessionId: null });

  it("gives a challenge back once", () => {
    const s = new ChallengeStore(() => 0);
    s.put("a", pending());
    assert.equal(s.take("a", "signin")?.challenge, "c");
    assert.equal(s.take("a", "signin"), null);
    assert.equal(s.take(null, "signin"), null);
  });

  it("refuses one past five minutes, or of the other kind, and uses it up either way", () => {
    let now = 0;
    const s = new ChallengeStore(() => now);
    s.put("a", pending());
    now = 5 * 60_000;
    assert.equal(s.take("a", "signin"), null);
    s.put("b", pending("register"));
    assert.equal(s.take("b", "signin"), null);
    assert.equal(s.take("b", "register"), null);
  });

  it("drops expired ones, then the oldest, when full", () => {
    let now = 0;
    const s = new ChallengeStore(() => now, 1000, 3);
    s.put("a", pending());
    now = 500;
    s.put("b", pending());
    s.put("c", pending());
    s.put("d", pending());
    assert.equal(s.size, 3);
    assert.equal(s.take("a", "signin"), null);
    now = 1600;
    s.put("e", pending());
    assert.equal(s.size, 1);
    assert.ok(s.take("e", "signin"));
  });
});

describe("adding a passkey", () => {
  it("asks for one the device keeps and unlocks itself, for this host, without attestation", async () => {
    const o = await addPasskeyOptions({
      user: { id: ALEX, email: "alex@example.com", displayName: "Alex" },
      rp: RP,
      existing: [{ credentialId: "AAAA", transports: ["internal", "bogus"] }],
    });
    assert.equal(o.rp.id, RP.rpId);
    assert.equal(o.user.id, b64(userHandle(ALEX)));
    assert.equal(o.attestation, "none");
    assert.equal(o.authenticatorSelection?.residentKey, "required");
    assert.equal(o.authenticatorSelection?.userVerification, "required");
    assert.deepEqual(o.excludeCredentials, [{ id: "AAAA", type: "public-key", transports: ["internal"] }]);
    assert.ok(o.challenge.length >= 32);
  });

  it("keeps the public key of an answer that checks out", async () => {
    const a = makeAuthenticator();
    const challenge = "Y2hhbGxlbmdlLW9uZQ";
    const p = await checkNewPasskey({ response: register(a, { challenge, flags: FLAGS.UP | FLAGS.UV | FLAGS.AT | FLAGS.BE | FLAGS.BS }), challenge, rp: RP });
    assert.ok(p);
    assert.equal(p.credentialId, a.id);
    assert.deepEqual(isoCBOR.decodeFirst(isoBase64URL.toBuffer(p.publicKey)), a.cose);
    assert.equal(p.backedUp, true);
    assert.equal(p.counter, 0);
    assert.deepEqual(p.transports, ["internal", "hybrid"]);
  });

  it("refuses another challenge, origin or host, no fingerprint or PIN, or a sign-in answer", async () => {
    const a = makeAuthenticator();
    const challenge = "Y2hhbGxlbmdlLXR3bw";
    const check = (r: RegistrationResponseJSON) => checkNewPasskey({ response: r, challenge, rp: RP });
    assert.ok(await check(register(a, { challenge })));
    assert.equal(await check(register(a, { challenge: "b3RoZXI" })), null);
    assert.equal(await check(register(a, { challenge, origin: "https://evil.example" })), null);
    assert.equal(await check(register(a, { challenge, origin: "http://wyvern.example.ts.net:8443" })), null);
    assert.equal(await check(register(a, { challenge, rpId: "evil.example" })), null);
    assert.equal(await check(register(a, { challenge, flags: FLAGS.UP | FLAGS.AT })), null);
    assert.equal(await check(register(a, { challenge, type: "webauthn.get" })), null);
  });
});

describe("signing in with a passkey", () => {
  it("asks for any passkey of this host, unlocked on the device", async () => {
    const o = await signInOptions(RP);
    assert.equal(o.rpId, RP.rpId);
    assert.equal(o.userVerification, "required");
    assert.deepEqual(o.allowCredentials ?? [], []);
  });

  it("accepts the passkey's own signature for this challenge", async () => {
    const a = makeAuthenticator();
    const stored = await added(a);
    const challenge = "c2lnbi1pbi1vbmU";
    assert.deepEqual(await checkPasskeySignIn({ response: signIn(a, { challenge }), challenge, rp: RP, stored }), { counter: 0 });
    assert.deepEqual(await checkPasskeySignIn({ response: signIn(a, { challenge, user: null }), challenge, rp: RP, stored }), { counter: 0 });
    assert.deepEqual(await checkPasskeySignIn({ response: signIn(a, { challenge, count: 7 }), challenge, rp: RP, stored: { ...stored, counter: 6 } }), { counter: 7 });
  });

  it("refuses anything else", async () => {
    const a = makeAuthenticator();
    const stored = await added(a);
    const challenge = "c2lnbi1pbi10d28";
    const check = (r: AuthenticationResponseJSON, s: StoredPasskey = stored, rp = RP) => checkPasskeySignIn({ response: r, challenge, rp, stored: s });
    // Another key's signature, another challenge, origin or host.
    assert.equal(await check(signIn(a, { challenge, key: makeAuthenticator().privateKey })), null);
    assert.equal(await check(signIn(a, { challenge: "b3RoZXI" })), null);
    assert.equal(await check(signIn(a, { challenge, origin: "https://evil.example" })), null);
    assert.equal(await check(signIn(a, { challenge, rpId: "evil.example" })), null);
    // Made on another address: it doesn't sign in here.
    assert.equal(await check(signIn(a, { challenge }), { ...stored, rpId: "localhost" }), null);
    // Another passkey's id, or a passkey claiming to be someone else's.
    assert.equal(await check(signIn(a, { challenge }), { ...stored, credentialId: makeAuthenticator().id }), null);
    assert.equal(await check(signIn(a, { challenge, user: JORDAN })), null);
    // Not unlocked with a fingerprint, face or PIN; or a counter that went backwards (a copied key).
    assert.equal(await check(signIn(a, { challenge, flags: FLAGS.UP })), null);
    assert.equal(await check(signIn(a, { challenge, count: 3 }), { ...stored, counter: 5 }), null);
  });
});

describe("userHandle", () => {
  it("is the id's 16 bytes", () => {
    assert.equal(Buffer.from(userHandle(ALEX)).toString("hex"), ALEX.replace(/-/g, ""));
    assert.throws(() => userHandle("not-a-uuid"));
  });
});
