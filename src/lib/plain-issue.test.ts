import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { plainIssue } from "./plain-issue";

test("what the validation library says never reaches a person as it is", () => {
  const said = (schema: z.ZodType, value: unknown) => plainIssue(schema.safeParse(value).error!.issues[0]);
  assert.equal(said(z.object({ payee: z.string().max(200) }), { payee: "x".repeat(300) }), "Payee: at most 200 characters.");
  assert.equal(said(z.object({ payee: z.string().min(1) }), { payee: "" }), "Payee: fill this in.");
  assert.equal(said(z.object({ expectedBy: z.string().min(8) }), { expectedBy: "2" }), "Expected by: at least 8 characters.");
  assert.equal(said(z.object({ amountCents: z.number().max(500) }), { amountCents: 501 }), "Amount: 500 at most.");
  assert.equal(said(z.object({ ids: z.array(z.string()).min(1) }), { ids: [] }), "Ids: at least 1.");
  assert.equal(said(z.object({ parts: z.array(z.object({ categoryId: z.uuid() })) }), { parts: [{ categoryId: "x" }] }), "Category: that can't be used here.");
  assert.equal(said(z.object({ name: z.string() }), {}), "Name: this is missing.");
  assert.equal(said(z.object({ email: z.email() }), { email: "x" }), "Email: that isn't an email address.");
  assert.equal(said(z.object({ kind: z.enum(["a", "b"]) }), { kind: "c" }), "Kind: that can't be used here.");
  assert.equal(said(z.string(), 5), "Something in that couldn't be read. Reload the page and try again.");
});

test("words written for the person stay", () => {
  const said = (message: string) => plainIssue(z.object({ timezone: z.string().refine(() => false, message) }).safeParse({ timezone: "x" }).error!.issues[0]);
  assert.equal(said("Unknown time zone"), "Unknown time zone");
  assert.equal(said("Invalid date"), "Timezone: Invalid date");
});
