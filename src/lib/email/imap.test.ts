import assert from "node:assert/strict";
import { test } from "node:test";
import { REFUSED_ADDRESS } from "@/lib/http/destination";
import { foundUids, imapSource, mailErrorKind, mayUseLocalMail } from "./imap";

test("a mail server on this machine is refused for everyone, one on the home network for a member", async () => {
  const at = (host: string, port: number, allowLocal: boolean) =>
    imapSource({ host, port, username: "x", password: "x", mailbox: "INBOX", allowLocal })
      .verify()
      .then(
        () => "opened",
        (err: unknown) => mailErrorKind(err),
      );
  // A name (looked up for the connection), an address typed as numbers, and both ports, encrypted from the start or not.
  const refused = await Promise.all([at("localhost", 993, true), at("localhost", 143, true), at("127.0.0.1", 143, true), at("192.168.1.10", 993, false), at("10.0.0.1", 143, false)]);
  assert.deepEqual(refused, ["address", "address", "address", "address", "address"]);
  assert.equal(mailErrorKind({ code: REFUSED_ADDRESS }), "address");
  assert.deepEqual([mayUseLocalMail("owner"), mayUseLocalMail("admin"), mayUseLocalMail("member")], [true, true, false]);
});

test("a search the server refused is a failed check, never an empty folder", () => {
  assert.deepEqual(foundUids([42, 41]), [42, 41]);
  assert.deepEqual(foundUids([]), []);
  for (const refused of [false, undefined]) assert.throws(() => foundUids(refused), (err) => mailErrorKind(err) === "network");
});
