import Link from "next/link";
import { notFound } from "next/navigation";
import clsx from "clsx";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ChevronLeft } from "lucide-react";
import { getCtx } from "@/server/context";
import { getMenuItem, FOOD_COST_TARGET } from "@/server/data/menu";
import {PageHeader, Section, Flag, th, td } from "@/components/platform";
import { Button } from "@/components/ui/button";
import { money, pct } from "@/lib/format";

export default async function MenuItemPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getCtx();
  const data = await getMenuItem(ctx, Number(id));
  if (!data) notFound();
  const { item, recipe, ingredients, plateCost } = data;
  const corp = ctx.role === "corporate";
  const foodPct = (100 * plateCost) / item.price_cents;

  return (
    <>
      <Link href="/menu" className="mb-3 inline-flex items-center gap-1 text-[13px] text-ink-2 hover:underline"><ChevronLeft size={14} />Menu & recipes</Link>
      <PageHeader title={item.name} scope={`${item.category}, ${money(item.price_cents, { exact: true })}`}
        actions={corp ? <Button size="sm" variant="outline" disabled title="Price changes sync from your POS (not part of this demo)">Edit price</Button> : undefined} />

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <Section title="Recipe" description={`Makes ${recipe?.yield_portions ?? 1} portion`}>
          <Table className="w-full">
            <TableHeader>
              <TableRow>
                <TableHead className={th}>Ingredient</TableHead>
                <TableHead className={clsx(th, "text-right")}>Quantity</TableHead>
                {corp && <TableHead className={clsx(th, "text-right")}>Unit cost</TableHead>}
                {corp && <TableHead className={clsx(th, "text-right")}>Line cost</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {ingredients.map((i) => (
                <TableRow key={i.name} className="border-b border-rule-soft last:border-0">
                  <TableCell className={td}>{i.name} <span className="text-xs text-ink-3">{i.supplier_category}</span></TableCell>
                  <TableCell className={clsx(td, "num text-right")}>{i.quantity} {i.unit}</TableCell>
                  {corp && <TableCell className={clsx(td, "num text-right text-ink-2")}>{money(i.unit_cost, { exact: true })}/{i.unit}</TableCell>}
                  {corp && <TableCell className={clsx(td, "num text-right")}>{money(i.line_cost, { exact: true })}</TableCell>}
                </TableRow>
              ))}
            </TableBody>
            {corp && (
              <TableFooter className="bg-transparent">
                <TableRow>
                  <TableCell className={clsx(td, "font-medium")} colSpan={3}>Plate cost</TableCell>
                  <TableCell className={clsx(td, "num text-right font-semibold")}>{money(plateCost, { exact: true })}</TableCell>
                </TableRow>
              </TableFooter>
            )}
          </Table>
        </Section>

        <div className="grid content-start gap-6">
          <Section title="Prep notes">
            <p className="px-5 py-4 text-[14px] leading-relaxed">{recipe?.prep_notes}</p>
          </Section>
          {corp && (
            <Section title="Economics">
              <dl className="divide-y divide-rule-soft text-[13.5px]">
                <Row k="Price" v={money(item.price_cents, { exact: true })} />
                <Row k="Plate cost" v={money(plateCost, { exact: true })} />
                <Row k="Margin per plate" v={money(item.price_cents - plateCost, { exact: true })} />
                <Row k="Food cost" v={<Flag tone={foodPct > FOOD_COST_TARGET ? "neg" : "pos"}><span className="num">{pct(foodPct)}</span></Flag>} />
              </dl>
              {foodPct > FOOD_COST_TARGET && (
                <p className="border-t border-rule-soft px-5 py-3 text-[12.5px] text-ink-2">
                  Above the {FOOD_COST_TARGET}% target. A price of {money(Math.ceil(plateCost / (FOOD_COST_TARGET / 100) / 25) * 25, { exact: true })} would bring it in line.
                </p>
              )}
            </Section>
          )}
        </div>
      </div>
    </>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="flex items-center justify-between px-5 py-2.5"><dt className="text-ink-2">{k}</dt><dd className="num font-medium">{v}</dd></div>;
}
