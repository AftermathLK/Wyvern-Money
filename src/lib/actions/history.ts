"use server";

import { z } from "zod";
import { requireSession, requireTransactionAccess } from "@/lib/auth/dal";
import { getTransactionHistory, type TransactionHistory } from "@/lib/data/history";
import { runAction } from "./result";

/** A transaction's change history, for anyone who can see the transaction. */
export async function loadTransactionHistoryAction(input: { id: string }) {
  return runAction<TransactionHistory>(async () => {
    const auth = await requireSession();
    const id = z.uuid().parse(input.id);
    const { transaction } = await requireTransactionAccess(auth, id, "viewer");
    return getTransactionHistory(auth, transaction);
  });
}
