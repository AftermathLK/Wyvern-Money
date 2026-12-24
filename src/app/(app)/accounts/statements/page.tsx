import { FileText, ListChecks, Lock, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccountsNav } from "@/components/accounts/accounts-nav";
import { LockPdfButton, UnlockStatementButton } from "@/components/accounts/statement-buttons";
import { Money } from "@/components/common/money";
import { PageHeader } from "@/components/common/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { getScope, requireSession } from "@/lib/auth/dal";
import { getStatementsPageData, type StatementAccount } from "@/lib/data/statements";
import { dayLabel, formatDateTime } from "@/lib/dates";
import { storedToPrinted } from "@/lib/finance/reconcile";
import { SCOPE_LABELS } from "@/lib/scope";

export const metadata: Metadata = { title: "Statements" };

const period = (start: string, closing: string) =>
  start.slice(0, 4) === closing.slice(0, 4) ? `${dayLabel(start)} – ${dayLabel(closing, true)}` : `${dayLabel(start, true)} – ${dayLabel(closing, true)}`;

const reconcileHref = (accountId: string, batchId?: string) =>
  `/accounts/statements/reconcile?account=${accountId}${batchId ? `&batch=${batchId}` : ""}`;

function AccountStatements({ a }: { a: StatementAccount }) {
  const printed = (cents: number) => storedToPrinted(cents, a.accountClass);
  const owed = a.accountClass === "credit_card";
  return (
    <Card className="gap-3">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-1.5">
            {a.visibility === "shared" && <Users className="size-3.5 shrink-0 text-muted-foreground" aria-label="Shared:" />}
            <span className="truncate">{a.name}</span>
          </CardTitle>
          <CardDescription className="truncate">{[a.institution, a.mask && `··${a.mask}`].filter(Boolean).join(" ") || " "}</CardDescription>
        </div>
        {a.editable && (
          <Button asChild size="sm" variant="outline">
            <Link href={reconcileHref(a.id)}>
              <ListChecks /> Reconcile
            </Link>
          </Button>
        )}
      </CardHeader>
      <CardContent className="grid gap-3">
        {a.pdfs.length > 0 && (
          <ul className="grid gap-2">
            {a.pdfs.map((p) => (
              <li key={p.batchId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-hairline p-3">
                <div className="min-w-0 text-sm">
                  <div className="flex items-center gap-1.5 font-medium">
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> PDF statement closing {dayLabel(p.closingDate, true)}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {p.rows} row{p.rows === 1 ? "" : "s"} imported
                    {p.closingCents !== null && (
                      <>
                        {" · "}
                        {owed ? "owed" : "closed at"} <Money cents={printed(p.closingCents)} currency={a.currency} />
                      </>
                    )}
                    {p.note && <> · {p.note}</>}
                  </div>
                </div>
                {a.editable &&
                  !p.waits &&
                  (p.ready ? (
                    <LockPdfButton batchId={p.batchId} reconcileHref={reconcileHref(a.id, p.batchId)} currency={a.currency} />
                  ) : (
                    <Button asChild size="sm" variant="ghost">
                      <Link href={reconcileHref(a.id, p.batchId)}>Reconcile it</Link>
                    </Button>
                  ))}
              </li>
            ))}
          </ul>
        )}
        {a.statements.length === 0 ? (
          <p className="text-sm text-muted-foreground">No locked statements yet.</p>
        ) : (
          <ul className="divide-y divide-hairline">
            {a.statements.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 first:pt-0 last:pb-0">
                <div className="min-w-0 text-sm">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="font-medium">{period(s.periodStart, s.closingDate)}</span>
                    {s.fromPdf && (
                      <Badge variant="outline" className="text-[10px]">
                        PDF
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    <Money cents={printed(s.openingCents)} currency={a.currency} /> → <Money cents={printed(s.closingCents)} currency={a.currency} />
                    {owed && " owed"} · {s.rows} transaction{s.rows === 1 ? "" : "s"}
                    {" · "}locked {s.lockedBy ? `by ${s.lockedBy} ` : ""}
                    {formatDateTime(s.lockedAt)}
                  </div>
                </div>
                {a.editable && s.newest && <UnlockStatementButton id={s.id} closing={dayLabel(s.closingDate, true)} rows={s.rows} />}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export default async function StatementsPage() {
  const auth = await requireSession();
  const scope = await getScope();
  const { accounts } = await getStatementsPageData(auth, scope);
  const locked = accounts.reduce((n, a) => n + a.statements.length, 0);

  return (
    <>
      <PageHeader
        title="Accounts & connections"
        description={`${SCOPE_LABELS[scope]} · ${locked} locked statement${locked === 1 ? "" : "s"}`}
        className="mb-4"
      />
      <AccountsNav />
      <p className="mb-4 max-w-3xl text-sm text-muted-foreground">
        Reconcile a statement: its closing date and balance, then tick off its transactions until the difference is zero, and lock it. Locked
        transactions keep their amount, date and account: a bank feed, an import or a merge can&apos;t change them, and they can&apos;t be deleted.
        Categories, notes and splits can still change. Unlocking the newest statement makes its transactions changeable again.
      </p>
      {accounts.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No accounts to reconcile here</EmptyTitle>
            <EmptyDescription>Checking, savings, cash and card accounts show up here, with the statements locked for each.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {accounts.map((a) => (
            <AccountStatements key={a.id} a={a} />
          ))}
        </div>
      )}
    </>
  );
}
