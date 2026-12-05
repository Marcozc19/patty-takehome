import "server-only";
import { client as sql } from "@/db";
import type { Ctx } from "../context";
import { getPnl } from "../data/pnl";
import { getPeriod, addDays } from "../period";
import type { Period } from "../period";

/**
 * Read-only resources exposed to mini apps (see src/runtime/sdk-types.d.ts).
 * Every query is filtered by ctx.tenantId and ctx.locationIds — identical to the platform's own pages.
 */
type P = Record<string, unknown>;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function range(p: P, defaultDays = 30) {
  const period = await getPeriod();
  const to = typeof p.to === "string" && DATE.test(p.to) ? p.to : period.asOf;
  const from = typeof p.from === "string" && DATE.test(p.from) ? p.from : addDays(to, -(defaultDays - 1));
  if (from > to) throw new GatewayError("`from` must be on or before `to`.");
  return { from, to, toExclusive: addDays(to, 1) };
}

function locs(ctx: Ctx, p: P): number[] {
  if (p.locationId === undefined || p.locationId === null) return ctx.locationIds;
  const id = Number(p.locationId);
  if (!ctx.locationIds.includes(id)) throw new GatewayError(`Location ${p.locationId} is not available to this user.`);
  return [id];
}

const cents = (v: unknown) => Math.round(Number(v)) / 100;

export class GatewayError extends Error {}

export const resources: Record<string, (ctx: Ctx, p: P) => Promise<unknown[]>> = {
  async locations(ctx) {
    return ctx.locations;
  },

  async reviews(ctx, p) {
    const { from, toExclusive } = await range(p);
    const ids = locs(ctx, p);
    const limit = Math.min(Number(p.limit ?? 500), 1000);
    const rows = await sql`
      select r.id, r.location_id, l.name as location_name, r.source, r.rating, r.author, r.body, r.created_at,
             (r.created_at at time zone 'America/Los_Angeles')::date::text as date, r.reply is not null as replied
      from reviews r join locations l on l.id = r.location_id
      where r.tenant_id = ${ctx.tenantId} and r.location_id in ${sql(ids)}
        and r.created_at >= ${from}::date and r.created_at < ${toExclusive}::date
        ${p.minRating ? sql`and r.rating >= ${Number(p.minRating)}` : sql``}
        ${p.maxRating ? sql`and r.rating <= ${Number(p.maxRating)}` : sql``}
      order by r.created_at desc limit ${limit}`;
    return rows.map((r) => ({ id: r.id, locationId: r.location_id, locationName: r.location_name, source: r.source, rating: r.rating,
      author: r.author, body: r.body, createdAt: new Date(r.created_at).toISOString(), date: r.date, replied: r.replied }));
  },

  async sales_daily(ctx, p) {
    const { from, to } = await range(p);
    const rows = await sql`
      select s.date::text as date, s.location_id, l.name as location_name, s.net_sales_cents, s.orders, s.guests, s.by_channel, s.by_daypart
      from daily_location_sales s join locations l on l.id = s.location_id
      where s.tenant_id = ${ctx.tenantId} and s.location_id in ${sql(locs(ctx, p))} and s.date between ${from} and ${to}
      order by s.date, s.location_id`;
    const toDollars = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, cents(v)]));
    return rows.map((r) => ({ date: r.date, locationId: r.location_id, locationName: r.location_name, netSales: cents(r.net_sales_cents),
      orders: r.orders, guests: r.guests, avgTicket: r.orders ? cents(r.net_sales_cents / r.orders) : 0,
      byChannel: toDollars(r.by_channel), byDaypart: toDollars(r.by_daypart) }));
  },

  async menu(ctx, p) {
    const rows = await sql`
      select m.id, m.name, m.category, m.description, m.price_cents,
        (select sum(ri.quantity * i.cost_per_unit_cents)::float8 from recipes r join recipe_ingredients ri on ri.recipe_id = r.id
          join ingredients i on i.id = ri.ingredient_id where r.menu_item_id = m.id) as plate_cost
      from menu_items m where m.tenant_id = ${ctx.tenantId} and m.is_active
        ${typeof p.category === "string" ? sql`and m.category = ${p.category}` : sql``}
      order by m.category, m.id`;
    const corp = ctx.role === "corporate";
    return rows.map((r) => ({ id: r.id, name: r.name, category: r.category, description: r.description, price: cents(r.price_cents),
      ...(corp ? { plateCost: cents(r.plate_cost ?? 0), foodCostPct: Math.round((1000 * (r.plate_cost ?? 0)) / r.price_cents) / 10 } : {}) }));
  },

  async pnl(ctx, p) {
    let period: Period = await getPeriod();
    if (p.from || p.to) {
      const r = await range(p, 28);
      const days = Math.round((Date.parse(r.toExclusive) - Date.parse(r.from)) / 86400000);
      period = { ...period, start: r.from, end: r.toExclusive, prevStart: addDays(r.from, -days), prevEnd: r.from, days };
    }
    const { byLocation } = await getPnl(ctx, period);
    return byLocation.map(({ locationId, name, current: c }) => ({
      locationId, locationName: name, revenue: cents(c.revenue), foodCost: cents(c.foodCost), labor: cents(c.labor),
      deliveryFees: cents(c.delivery), operating: cents(c.opex), net: cents(c.net), netMarginPct: round1(c.netMargin),
      foodCostPct: round1(c.foodPct), laborPct: round1(c.laborPct), orders: c.orders, avgTicket: cents(c.avgTicket),
    }));
  },

  async purchases(ctx, p) {
    const { from, toExclusive } = await range(p, 60);
    const rows = await sql`
      select po.id, po.location_id, l.name as location_name, s.name as supplier, s.category, po.status, po.ordered_at,
             (po.expected_at at time zone 'America/Los_Angeles')::date::text as expected_date, po.total_cents
      from purchase_orders po join locations l on l.id = po.location_id join suppliers s on s.id = po.supplier_id
      where po.tenant_id = ${ctx.tenantId} and po.location_id in ${sql(locs(ctx, p))}
        and po.expected_at >= ${from}::date and po.expected_at < ${addDays(toExclusive, 14)}::date
        ${typeof p.status === "string" ? sql`and po.status = ${p.status}` : sql``}
      order by po.expected_at desc limit 500`;
    return rows.map((r) => ({ id: r.id, locationId: r.location_id, locationName: r.location_name, supplier: r.supplier, category: r.category,
      status: r.status, orderedAt: new Date(r.ordered_at).toISOString(), expectedDate: r.expected_date, total: cents(r.total_cents) }));
  },

  async labor_daily(ctx, p) {
    const { from, toExclusive } = await range(p);
    const rows = await sql`
      select (sh.clock_in at time zone 'America/Los_Angeles')::date::text as date, sh.location_id, l.name as location_name,
             sum(extract(epoch from sh.clock_out - sh.clock_in) / 3600)::float8 as hours, sum(sh.labor_cost_cents)::float8 as cost, count(*)::int as shifts
      from shifts sh join locations l on l.id = sh.location_id
      where sh.tenant_id = ${ctx.tenantId} and sh.location_id in ${sql(locs(ctx, p))}
        and sh.clock_in >= ${from}::date and sh.clock_in < ${toExclusive}::date
      group by 1, 2, 3 order by 1, 2`;
    return rows.map((r) => ({ date: r.date, locationId: r.location_id, locationName: r.location_name, hours: round1(r.hours), cost: cents(r.cost), shifts: r.shifts }));
  },
};

const round1 = (v: number) => Math.round(v * 10) / 10;
