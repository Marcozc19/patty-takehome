import Link from "next/link";
import { SubmitButton } from "@/components/pending";
import { notFound } from "next/navigation";
import clsx from "clsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ChevronLeft } from "lucide-react";
import { getCtx } from "@/server/context";
import { getPurchaseOrder } from "@/server/data/purchases";
import { markReceivedAction } from "@/server/actions";
import {PageHeader, Section, Flag, th, td } from "@/components/platform";
import { money, date } from "@/lib/format";

export default async function PurchaseOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getCtx();
  const data = await getPurchaseOrder(ctx, Number(id));
  if (!data) notFound(); // also what another tenant / another store's GM sees
  const { po, lines } = data;

  return (
    <>
      <Link href="/purchases" className="mb-3 inline-flex items-center gap-1 text-[13px] text-ink-2 hover:underline"><ChevronLeft size={14} />Purchases</Link>
      <PageHeader title={`PO-${String(po.id).padStart(5, "0")}`} scope={`${po.supplier} to ${po.location_name}`}
        actions={po.status === "ordered" ? (
          <form action={markReceivedAction}><input type="hidden" name="poId" value={po.id} /><SubmitButton size="sm" pendingLabel="Saving…">Mark received</SubmitButton></form>
        ) : <Flag tone="muted">{po.status === "received" ? `Received ${date(po.received_at)}` : "Draft"}</Flag>} />

      <dl className="mb-6 flex flex-wrap gap-x-10 gap-y-3 rounded-lg border border-border bg-card px-6 py-4 text-[13.5px]">
        <div><dt className="text-xs text-ink-3">Category</dt><dd className="mt-0.5 font-medium">{po.category}</dd></div>
        <div><dt className="text-xs text-ink-3">Ordered</dt><dd className="mt-0.5 font-medium">{date(po.ordered_at, { weekday: "short", month: "short", day: "numeric" })}</dd></div>
        <div><dt className="text-xs text-ink-3">Expected</dt><dd className="mt-0.5 font-medium">{date(po.expected_at, { weekday: "short", month: "short", day: "numeric" })}</dd></div>
        <div><dt className="text-xs text-ink-3">Total</dt><dd className="num mt-0.5 font-medium">{money(po.total_cents, { exact: true })}</dd></div>
      </dl>

      <Section title="Items">
        <Table className="w-full">
          <TableHeader>
            <TableRow>
              <TableHead className={th}>Item</TableHead>
              <TableHead className={clsx(th, "text-right")}>Quantity</TableHead>
              <TableHead className={clsx(th, "text-right")}>Unit cost</TableHead>
              <TableHead className={clsx(th, "text-right")}>Line total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((l) => (
              <TableRow key={l.id} className="border-b border-rule-soft last:border-0">
                <TableCell className={td}>{l.name}</TableCell>
                <TableCell className={clsx(td, "num text-right")}>{Number(l.quantity).toLocaleString()} {l.unit}</TableCell>
                <TableCell className={clsx(td, "num text-right text-ink-2")}>{money(Number(l.unit_cost_cents), { exact: true })}</TableCell>
                <TableCell className={clsx(td, "num text-right")}>{money(Number(l.quantity) * Number(l.unit_cost_cents), { exact: true })}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>
    </>
  );
}
