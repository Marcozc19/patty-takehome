import "server-only";
import { client as sql } from "@/db";
import type { Ctx } from "../context";
import { addDays, type Period } from "../period";

export const DELIVERY_COMMISSION = 0.25;

export type Pnl = {
  revenue: number; orders: number; guests: number; avgTicket: number;
  foodCost: number; theoreticalFood: number; labor: number; delivery: number; opex: number;
  totalCost: number; net: number;
  foodPct: number; theoFoodPct: number; variancePct: number; laborPct: number; primePct: number; netMargin: number;
};

type Raw = { location_id: number; bucket: string; revenue: number; orders: number; guests: number; theo: number; delivery_sales: number; food: number; labor: number; opex: number };

/**
 * Revenue (POS) − Costs (food purchases + labor + delivery commissions + prorated opex) = Net.
 * Grouped by location and by `bucket` ('period' or ISO week start). Always tenant + location scoped.
 */
async function rawPnl(ctx: Ctx, locIds: number[], start: string, end: string, bucket: "period" | "week"): Promise<Raw[]> {
  if (locIds.length === 0) return [];
  const b = bucket === "week" ? sql`date_trunc('week', d)::date::text` : sql`'period'`;
  return (await sql`
    with days as (select d::date as d from generate_series(${start}::date, ${end}::date - 1, interval '1 day') d),
    sales as (
      select location_id, ${b} as bucket, sum(net_sales_cents) revenue, sum(orders) orders, sum(guests) guests,
             sum(theoretical_food_cost_cents) theo,
             sum(coalesce((by_channel->>'doordash')::numeric, 0) + coalesce((by_channel->>'ubereats')::numeric, 0)) delivery_sales
      from daily_location_sales s join days on days.d = s.date
      where tenant_id = ${ctx.tenantId} and location_id in ${sql(locIds)}
      group by 1, 2),
    food as (
      select location_id, ${b} as bucket, sum(total_cents) food
      from purchase_orders po join days on days.d = (po.expected_at at time zone 'America/Los_Angeles')::date
      where tenant_id = ${ctx.tenantId} and location_id in ${sql(locIds)} and status <> 'draft'
      group by 1, 2),
    labor as (
      select location_id, ${b} as bucket, sum(labor_cost_cents) labor
      from shifts sh join days on days.d = (sh.clock_in at time zone 'America/Los_Angeles')::date
      where tenant_id = ${ctx.tenantId} and location_id in ${sql(locIds)}
      group by 1, 2),
    opex as (
      select location_id, ${b} as bucket,
             sum(amount_cents::numeric / extract(day from (month + interval '1 month' - interval '1 day'))) opex
      from operating_expenses e join days on date_trunc('month', days.d)::date = e.month
      where tenant_id = ${ctx.tenantId} and location_id in ${sql(locIds)}
      group by 1, 2)
    select s.location_id, s.bucket, s.revenue::float8 revenue, s.orders::int orders, s.guests::int guests, s.theo::float8 theo,
           s.delivery_sales::float8 delivery_sales, coalesce(f.food, 0)::float8 food, coalesce(l.labor, 0)::float8 labor, coalesce(o.opex, 0)::float8 opex
    from sales s
    left join food f using (location_id, bucket)
    left join labor l using (location_id, bucket)
    left join opex o using (location_id, bucket)
    order by s.bucket, s.location_id`) as unknown as Raw[];
}

function toPnl(rows: Raw[]): Pnl {
  const sum = (k: keyof Raw) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  const revenue = sum("revenue"), orders = sum("orders"), guests = sum("guests");
  const foodCost = sum("food"), theoreticalFood = sum("theo"), labor = sum("labor"), opex = sum("opex");
  const delivery = sum("delivery_sales") * DELIVERY_COMMISSION;
  const totalCost = foodCost + labor + delivery + opex;
  const pct = (x: number) => (revenue ? (100 * x) / revenue : 0);
  return {
    revenue, orders, guests, avgTicket: orders ? revenue / orders : 0,
    foodCost, theoreticalFood, labor, delivery, opex, totalCost, net: revenue - totalCost,
    foodPct: pct(foodCost), theoFoodPct: pct(theoreticalFood), variancePct: pct(foodCost - theoreticalFood),
    laborPct: pct(labor), primePct: pct(foodCost + labor), netMargin: pct(revenue - totalCost),
  };
}

export type LocationPnl = { locationId: number; name: string; current: Pnl; previous: Pnl };

/** Current vs previous period, per location in scope, plus the scope total. */
export async function getPnl(ctx: Ctx, period: Period, locIds = ctx.locationIds) {
  const [cur, prev] = await Promise.all([
    rawPnl(ctx, locIds, period.start, period.end, "period"),
    rawPnl(ctx, locIds, period.prevStart, period.prevEnd, "period"),
  ]);
  const names = new Map(ctx.locations.map((l) => [l.id, l.name]));
  const byLocation: LocationPnl[] = locIds.map((id) => ({
    locationId: id, name: names.get(id) ?? `#${id}`,
    current: toPnl(cur.filter((r) => r.location_id === id)),
    previous: toPnl(prev.filter((r) => r.location_id === id)),
  }));
  return { total: { current: toPnl(cur), previous: toPnl(prev) }, byLocation };
}

/** Weekly series for charts (scope total + per-location net margin). */
export async function getWeeklyPnl(ctx: Ctx, period: Period, weeks = 12, locIds = ctx.locationIds) {
  const start = addDays(period.end, -weeks * 7);
  const rows = await rawPnl(ctx, locIds, start, period.end, "week");
  const buckets = [...new Set(rows.map((r) => r.bucket))].sort();
  return buckets.map((wk) => {
    const wr = rows.filter((r) => r.bucket === wk);
    const t = toPnl(wr);
    const perLocation: Record<string, number> = {};
    for (const id of locIds) {
      const lp = toPnl(wr.filter((r) => r.location_id === id));
      perLocation[ctx.locations.find((l) => l.id === id)?.name ?? String(id)] = Math.round(lp.netMargin * 10) / 10;
    }
    return {
      week: wk,
      label: new Date(wk + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
      revenue: Math.round(t.revenue / 100), food: Math.round(t.foodCost / 100), labor: Math.round(t.labor / 100),
      other: Math.round((t.delivery + t.opex) / 100), net: Math.round(t.net / 100), netMargin: Math.round(t.netMargin * 10) / 10,
      perLocation,
    };
  });
}

/** Sales mix by channel and daypart for the period. */
export async function getSalesMix(ctx: Ctx, period: Period, locIds = ctx.locationIds) {
  if (!locIds.length) return { channel: [], daypart: [] };
  const rows = await sql`
    select by_channel, by_daypart from daily_location_sales
    where tenant_id = ${ctx.tenantId} and location_id in ${sql(locIds)} and date >= ${period.start} and date < ${period.end}`;
  const agg = (key: "by_channel" | "by_daypart") => {
    const m = new Map<string, number>();
    for (const r of rows) for (const [k, v] of Object.entries(r[key] as Record<string, number>)) m.set(k, (m.get(k) ?? 0) + Number(v));
    const total = [...m.values()].reduce((a, b) => a + b, 0) || 1;
    return [...m.entries()].map(([name, v]) => ({ name, value: v, pct: (100 * v) / total })).sort((a, b) => b.value - a.value);
  };
  return { channel: agg("by_channel"), daypart: agg("by_daypart") };
}
