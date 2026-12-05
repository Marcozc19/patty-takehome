import Link from "next/link";
import clsx from "clsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getCtx } from "@/server/context";
import { getPeriod } from "@/server/period";
import { listMenu, FOOD_COST_TARGET, type MenuRow } from "@/server/data/menu";
import {PageHeader, Section, Flag, th, td } from "@/components/platform";
import { Button } from "@/components/ui/button";
import { money, pct, int } from "@/lib/format";

const QUADRANT: Record<MenuRow["quadrant"], { tone: "pos" | "warn" | "muted" | "neg"; hint: string }> = {
  Star: { tone: "pos", hint: "Popular and profitable. Keep it front and center." },
  Plowhorse: { tone: "warn", hint: "Popular, lower margin. Look at portion or price." },
  Puzzle: { tone: "muted", hint: "Profitable, not selling. Try better placement." },
  Dog: { tone: "neg", hint: "Low sales and margin. Candidate to cut." },
};

export default async function MenuPage() {
  const ctx = await getCtx();
  const period = await getPeriod();
  const items = await listMenu(ctx, period);
  const corp = ctx.role === "corporate";
  const categories = [...new Set(items.map((i) => i.category))];
  const units = items.reduce((s, i) => s + i.unitsSold, 0);
  const revenue = items.reduce((s, i) => s + i.revenueCents, 0);
  const theoCost = items.reduce((s, i) => s + i.plateCostCents * i.unitsSold, 0);
  const topSeller = [...items].sort((a, b) => b.unitsSold - a.unitsSold)[0];

  return (
    <>
      <PageHeader title="Menu & recipes"
        scope={corp ? `${ctx.tenant.name} menu, sales from all ${ctx.locations.length} locations` : `${ctx.tenant.name} menu, sales at ${ctx.locations[0].name}`}
        period={period.label}
        actions={corp ? <Button size="sm" variant="outline" disabled title="Menu edits sync from your POS (not part of this demo)">Add item</Button> : undefined} />

      <div className="mb-6 flex flex-wrap gap-x-10 gap-y-3 rounded-lg border border-border bg-card px-6 py-4">
        <Stat label="Items on menu" value={String(items.length)} />
        <Stat label="Items sold" value={int(units)} />
        <Stat label="Menu revenue" value={money(revenue, { compact: true })} />
        {corp && <Stat label="Recipe food cost" value={pct((100 * theoCost) / (revenue || 1))} note={`Target ${FOOD_COST_TARGET}% or less per item`} />}
        {topSeller && <Stat label="Top seller" value={topSeller.name} note={`${int(topSeller.unitsSold)} sold`} />}
      </div>

      <div className="space-y-6">
        {categories.map((cat) => (
          <Section key={cat} title={cat}>
            <div className="overflow-x-auto">
              <Table className="w-full min-w-[860px] table-fixed">
                <TableHeader>
                  <TableRow>
                    <TableHead className={clsx(th, "w-[34%]")}>Item</TableHead>
                    <TableHead className={clsx(th, "text-right")}>Price</TableHead>
                    {corp && <TableHead className={clsx(th, "text-right")}>Plate cost</TableHead>}
                    {corp && <TableHead className={clsx(th, "text-right")}>Food cost</TableHead>}
                    {corp && <TableHead className={clsx(th, "text-right")}>Margin per plate</TableHead>}
                    <TableHead className={clsx(th, "text-right")}>Sold</TableHead>
                    <TableHead className={clsx(th, "text-right")}>Share of items</TableHead>
                    {corp && <TableHead className={th}>Menu class</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.filter((i) => i.category === cat).map((i) => (
                    <TableRow key={i.id} className="border-b border-rule-soft last:border-0 hover:bg-accent/60">
                      <TableCell className={clsx(td, "whitespace-normal")}>
                        <Link href={`/menu/${i.id}`} className="font-medium hover:underline">{i.name}</Link>
                        <div className="text-xs text-ink-3">{i.description}</div>
                      </TableCell>
                      <TableCell className={clsx(td, "num text-right")}>{money(i.priceCents, { exact: true })}</TableCell>
                      {corp && <TableCell className={clsx(td, "num text-right text-ink-2")}>{money(i.plateCostCents, { exact: true })}</TableCell>}
                      {corp && (
                        <TableCell className={clsx(td, "num text-right", i.foodCostPct > FOOD_COST_TARGET && "text-destructive font-medium")}>
                          {pct(i.foodCostPct)}
                        </TableCell>
                      )}
                      {corp && <TableCell className={clsx(td, "num text-right")}>{money(i.marginCents, { exact: true })}</TableCell>}
                      <TableCell className={clsx(td, "num text-right")}>{int(i.unitsSold)}</TableCell>
                      <TableCell className={clsx(td, "num text-right text-ink-2")}>{pct(i.mixPct)}</TableCell>
                      {corp && <TableCell className={td}><span title={QUADRANT[i.quadrant].hint}><Flag tone={QUADRANT[i.quadrant].tone}>{i.quadrant}</Flag></span></TableCell>}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </Section>
        ))}
      </div>
      {corp && (
        <p className="mt-4 text-xs leading-relaxed text-ink-3">
          Menu class compares each item&apos;s popularity with its margin: Star (popular, profitable), Plowhorse (popular, lower margin), Puzzle (profitable, slow), Dog (neither). Hover a label for the suggested action.
        </p>
      )}
    </>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div>
      <div className="text-xs text-ink-3">{label}</div>
      <div className="num mt-0.5 text-[18px] font-semibold">{value}</div>
      {note && <div className="text-xs text-ink-3">{note}</div>}
    </div>
  );
}
