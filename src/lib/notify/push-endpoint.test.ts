import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { giveUpOnDevice, isAllowedPushEndpoint, MAX_REFUSALS, pushEnded, pushFailureText, REFUSED_FOR_MS, refusesDevice } from "@/lib/notify/push-endpoint";

describe("push endpoints the server posts to", () => {
  test("the browsers' push services", () => {
    for (const url of [
      "https://fcm.googleapis.com/fcm/send/abc:def",
      "https://android.googleapis.com/gcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
      "https://web.push.apple.com/QGuQ",
      "https://api.push.apple.com/3/device/abc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
      "https://FCM.GoogleAPIs.com/fcm/send/abc",
      "https://fcm.googleapis.com:443/fcm/send/abc",
    ]) {
      assert.equal(isAllowedPushEndpoint(url), true, url);
    }
  });

  test("anything else, this server's own network included", () => {
    for (const url of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/fcm/send/abc",
      "https://user:pass@fcm.googleapis.com/fcm/send/abc",
      "https://localhost/push",
      "https://127.0.0.1/push",
      "https://192.168.1.10/push",
      "https://[::1]/push",
      "https://169.254.169.254/latest/meta-data",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evilfcm.googleapis.com.example/x",
      "https://notify.windows.com/x",
      "https://xnotify.windows.com/x",
      "https://push.apple.com/x",
      "file:///etc/passwd",
      "not a url",
      "",
    ]) {
      assert.equal(isAllowedPushEndpoint(url), false, url);
    }
  });
});

describe("what a failed push is called", () => {
  test("by status, never the service's own text", () => {
    assert.equal(pushFailureText(undefined), "Couldn't reach the push service.");
    assert.equal(pushFailureText(410), "This device's subscription has ended.");
    assert.equal(pushFailureText(404), "This device's subscription has ended.");
    assert.equal(pushFailureText(403), "The push service didn't accept this server's keys.");
    assert.equal(pushFailureText(429), "The push service asked to wait before sending more.");
    assert.equal(pushFailureText(503), "The push service is unavailable right now.");
    assert.equal(pushFailureText(400), "The push service refused the message.");
    assert.match(pushFailureText(302), /HTTP 302/);
  });
});

describe("which failures count against a device", () => {
  test("only a refusal of the device itself", () => {
    for (const s of [400, 401, 403]) assert.equal(refusesDevice(s), true, String(s));
    // This server's connection (no answer), the push service's own trouble, and a message too large.
    for (const s of [undefined, 302, 408, 413, 429, 500, 502, 503]) assert.equal(refusesDevice(s), false, String(s));
  });
  test("an ended subscription is its own case", () => {
    for (const s of [404, 410]) {
      assert.equal(pushEnded(s), true);
      assert.equal(refusesDevice(s), false);
    }
    for (const s of [undefined, 403, 503]) assert.equal(pushEnded(s), false, String(s));
  });
  test("given up on after enough refusals and a week without a delivery, never on one alone", () => {
    const now = new Date("2026-03-20T12:00:00Z");
    const ago = (ms: number) => new Date(now.getTime() - ms);
    assert.equal(giveUpOnDevice(MAX_REFUSALS, ago(REFUSED_FOR_MS), now), true);
    assert.equal(giveUpOnDevice(MAX_REFUSALS - 1, ago(REFUSED_FOR_MS * 4), now), false);
    assert.equal(giveUpOnDevice(MAX_REFUSALS * 5, ago(REFUSED_FOR_MS - 1), now), false);
  });
});
