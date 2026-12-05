import Link from "next/link";
import { SubmitButton } from "@/components/pending";
import { notFound } from "next/navigation";
import clsx from "clsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getCtx, scopeLocations } from "@/server/context";
import { getPeriod } from "@/server/period";
import { listPurchaseOrders, getSpendBreakdown, type PurchaseOrderRow } from "@/server/data/purchases";
import { getPnl } from "@/server/data/pnl";
import { markReceivedAction } from "@/server/actions";
import {PageHeader, Section, Flag, FilterLink, th, td } from "@/components/platform";
import { Button } from "@/components/ui/button";
import { money, pct, date } from "@/lib/format";

type SP = Promise<{ location?: string; status?: string; supplier?: string }>;

export default async function PurchasesPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const ctx = await getCtx();
  const period = await getPeriod();
  const corp = ctx.role === "corporate";
  const locIds = scopeLocations(ctx, sp.location);
  if (locIds.length === 0) notFound();

  const [orders, spend, pnl] = await Promise.all([
    listPurchaseOrders(ctx, locIds, { status: sp.status, supplier: sp.supplier, limit: 80 }),
    getSpendBreakdown(ctx, period, locIds),
    getPnl(ctx, period, locIds),
  ]);
  const open = orders.filter((o) => o.status === "ordered");
  const totalSpend = spend.bySupplier.reduce((s, r) => s + r.total, 0);
  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams(Object.entries({ ...sp, ...patch }).filter(([, v]) => v) as [string, string][]);
    return `/purchases${p.toString() ? `?${p}` : ""}`;
  };
  const scopeLabel = corp
    ? locIds.length === ctx.locationIds.length ? `All ${ctx.locations.length} locations` : ctx.locations.find((l) => l.id === locIds[0])!.name
    : ctx.locations[0].name;

  return (
    <>
      <PageHeader title="Purchases" scope={scopeLabel} period={period.label}
        actions={<Button size="sm" disabled title="Ordering from suppliers is not part of this demo">New purchase order</Button>} />

      <div className="grid gap-6 lg:grid-cols-[1fr_1fr]">
        <Section title="Spend by supplier" description={`${money(totalSpend)} received or on order, ${pct(pnl.total.current.foodPct)} of sales`}>
          <ul className="space-y-3 px-5 py-4">
            {spend.bySupplier.map((s) => (
              <li key={s.id}>
                <div className="flex items-baseline justify-between text-[13.5px]">
                  <Link href={qs({ supplier: sp.supplier === String(s.id) ? undefined : String(s.id) })}
                    className={clsx("hover:underline", sp.supplier === String(s.id) && "font-semibold")}>
                    {s.name} <span className="text-xs text-ink-3">{s.category}</span>
                  </Link>
                  <span className="num">{money(s.total)}</span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-rule-soft">
                  <div className="h-full rounded-full bg-[#6f8f82]" style={{ width: `${(100 * s.total) / (totalSpend || 1)}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </Section>

        {corp && locIds.length > 1 ? (
          <Section title="Food cost by location" description="Purchases vs. what recipes say sales should have used">
            <Table className="w-full">
              <TableHeader>
                <TableRow>
                  <TableHead className={th}>Location</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Purchases</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Actual</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Recipe</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Gap</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pnl.byLocation.map((l) => (
                  <TableRow key={l.locationId} className="border-b border-rule-soft last:border-0">
                    <TableCell className={td}><Link href={qs({ location: String(l.locationId) })} className="font-medium hover:underline">{l.name}</Link></TableCell>
                    <TableCell className={clsx(td, "num text-right")}>{money(l.current.foodCost, { compact: true })}</TableCell>
                    <TableCell className={clsx(td, "num text-right")}>{pct(l.current.foodPct)}</TableCell>
                    <TableCell className={clsx(td, "num text-right text-ink-2")}>{pct(l.current.theoFoodPct)}</TableCell>
                    <TableCell className={clsx(td, "num text-right", l.current.variancePct > 1.5 ? "font-medium text-destructive" : "text-ink-2")}>+{l.current.variancePct.toFixed(1)} pts</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="border-t border-rule-soft px-5 py-2.5 text-xs text-ink-3">A gap above 1.5 pts usually means waste, over-portioning or theft.</p>
          </Section>
        ) : (
          <Section title="Deliveries to receive" description={open.length ? `${open.length} open order${open.length === 1 ? "" : "s"}. Check items against the invoice, then mark received.` : undefined}>
            {open.length === 0 ? <p className="px-5 py-6 text-sm text-ink-3">Nothing waiting. All deliveries are checked in.</p> : (
              <ul className="divide-y divide-rule-soft">
                {open.map((po) => (
                  <li key={po.id} className="flex items-center justify-between gap-3 px-5 py-3">
                    <div>
                      <Link href={`/purchases/${po.id}`} className="text-[13.5px] font-medium hover:underline">{po.supplier}</Link>
                      <div className="text-xs text-ink-3">{po.lineCount} items, {money(po.totalCents)}, expected {date(po.expectedAt, { weekday: "short", month: "short", day: "numeric" })}</div>
                    </div>
                    <ReceiveButton id={po.id} />
                  </li>
                ))}
              </ul>
            )}
          </Section>
        )}
      </div>

      <Section className="mt-6" title="Purchase orders"
        aside={
          <div className="flex flex-wrap items-center gap-1">
            {corp && (
              <>
                <FilterLink href={qs({ location: undefined })} active={!sp.location}>All locations</FilterLink>
                {ctx.locations.map((l) => <FilterLink key={l.id} href={qs({ location: String(l.id) })} active={sp.location === String(l.id)}>{l.name}</FilterLink>)}
                <span className="mx-1 h-4 w-px bg-border" />
              </>
            )}
            {[undefined, "ordered", "received", "draft"].map((s) => (
              <FilterLink key={s ?? "all"} href={qs({ status: s })} active={sp.status === s}>{s ? s[0].toUpperCase() + s.slice(1) : "Any status"}</FilterLink>
            ))}
          </div>
        }>
        <div className="overflow-x-auto">
          <Table className="w-full">
            <TableHeader>
              <TableRow>
                <TableHead className={th}>Order</TableHead>
                {corp && <TableHead className={th}>Location</TableHead>}
                <TableHead className={th}>Supplier</TableHead>
                <TableHead className={th}>Ordered</TableHead>
                <TableHead className={th}>Expected</TableHead>
                <TableHead className={th}>Status</TableHead>
                <TableHead className={clsx(th, "text-right")}>Total</TableHead>
                <TableHead className={th}><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.map((po) => (
                <TableRow key={po.id} className="border-b border-rule-soft last:border-0 hover:bg-accent/60">
                  <TableCell className={td}><Link href={`/purchases/${po.id}`} className="num font-medium hover:underline">PO-{String(po.id).padStart(5, "0")}</Link></TableCell>
                  {corp && <TableCell className={td}>{po.locationName}</TableCell>}
                  <TableCell className={td}>{po.supplier} <span className="text-xs text-ink-3">{po.category}</span></TableCell>
                  <TableCell className={clsx(td, "text-ink-2")}>{date(po.orderedAt)}</TableCell>
                  <TableCell className={clsx(td, "text-ink-2")}>{date(po.expectedAt)}</TableCell>
                  <TableCell className={td}><StatusFlag po={po} asOf={period.asOf} /></TableCell>
                  <TableCell className={clsx(td, "num text-right")}>{money(po.totalCents)}</TableCell>
                  <TableCell className={clsx(td, "text-right")}>{po.status === "ordered" && <ReceiveButton id={po.id} compact />}</TableCell>
                </TableRow>
              ))}
              {orders.length === 0 && <TableRow><TableCell className={clsx(td, "text-ink-3")} colSpan={8}>No purchase orders match these filters.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>
      </Section>
    </>
  );
}

function StatusFlag({ po, asOf }: { po: PurchaseOrderRow; asOf: string }) {
  if (po.status === "received") return <Flag tone="muted">Received</Flag>;
  if (po.status === "draft") return <Flag tone="muted">Draft</Flag>;
  const late = new Date(po.expectedAt) < new Date(asOf + "T08:00:00-08:00");
  return late ? <Flag tone="warn">Late</Flag> : <Flag tone="pos">Ordered</Flag>;
}

function ReceiveButton({ id, compact }: { id: number; compact?: boolean }) {
  return (
    <form action={markReceivedAction}>
      <input type="hidden" name="poId" value={id} />
      <SubmitButton size="sm" variant={compact ? "outline" : "default"} pendingLabel="Saving…">Mark received</SubmitButton>
    </form>
  );
}
