import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { BackupFormatError } from "@/lib/backup/format";
import { checkBackupOwnership } from "@/lib/backup/household";

const HH = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

type UserRow = { id: string; household_id: string; role?: string; is_active?: boolean };

/** A backup of just a household and its users (the ownership rules don't need more). */
function backup(users: UserRow[], opts: { roleColumn?: boolean; householdId?: string } = {}) {
  const userColumns = ["id", "household_id", ...(opts.roleColumn === false ? [] : ["role"]), "is_active"];
  return {
    manifest: {
      household: { id: HH, name: "Test" },
      tables: [
        { name: "households", columns: ["id", "name"], rows: 1 },
        { name: "users", columns: userColumns, rows: users.length },
      ],
    },
    chunks: [
      { table: "households", text: JSON.stringify([{ id: opts.householdId ?? HH, name: "Test" }]) },
      { table: "users", text: JSON.stringify(users) },
    ],
  };
}

const user = (n: number, role: string, isActive = true): UserRow => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  household_id: HH,
  role,
  is_active: isActive,
});

const passes = (b: ReturnType<typeof backup>) => checkBackupOwnership(b.manifest, b.chunks);
const refused = (b: ReturnType<typeof backup>) => assert.throws(() => passes(b), BackupFormatError);

describe("a backup's ownership", () => {
  test("one active owner, any number of others", () => {
    passes(backup([user(1, "owner"), user(2, "admin"), user(3, "member")]));
    // A deactivated former owner beside the current one is fine.
    passes(backup([user(1, "owner"), user(2, "owner", false), user(3, "member")]));
  });

  test("no active owner, or two, is refused", () => {
    refused(backup([user(1, "admin"), user(2, "member")]));
    refused(backup([user(1, "owner", false), user(2, "member")]));
    refused(backup([user(1, "owner"), user(2, "owner")]));
  });

  test("a users table without its role column is refused (every user would take the default)", () => {
    refused(backup([{ id: user(1, "owner").id, household_id: HH, is_active: true }], { roleColumn: false }));
  });

  test("rows of another household are refused", () => {
    refused(backup([user(1, "owner"), { ...user(2, "member"), household_id: OTHER }]));
    refused(backup([user(1, "owner")], { householdId: OTHER }));
  });

  test("row counts must match the manifest", () => {
    const b = backup([user(1, "owner"), user(2, "member")]);
    b.manifest.tables[1].rows = 3;
    refused(b);
  });
});
