import "server-only";
import { client as sql } from "@/db";
import type { Ctx } from "../context";
import type { Period } from "../period";

export const FOOD_COST_TARGET = 30;

export type MenuRow = {
  id: number; name: string; category: string; description: string; priceCents: number;
  plateCostCents: number; foodCostPct: number; unitsSold: number; revenueCents: number; marginCents: number; mixPct: number;
  quadrant: "Star" | "Plowhorse" | "Puzzle" | "Dog";
};

/** Menu is brand-level; sales mix is scoped to the caller's locations (GM → own store only). */
export async function listMenu(ctx: Ctx, period: Period, locIds = ctx.locationIds): Promise<MenuRow[]> {
  const rows = await sql`
    with plate as (
      select r.menu_item_id, sum(ri.quantity * i.cost_per_unit_cents)::float8 / max(r.yield_portions) as cost
      from recipes r join recipe_ingredients ri on ri.recipe_id = r.id join ingredients i on i.id = ri.ingredient_id
      where r.tenant_id = ${ctx.tenantId} group by 1),
    sold as (
      select oi.menu_item_id, sum(oi.quantity)::int as units, sum(oi.quantity * oi.unit_price_cents)::float8 as revenue
      from order_items oi join orders o on o.id = oi.order_id
      where oi.tenant_id = ${ctx.tenantId} and oi.location_id in ${sql(locIds.length ? locIds : [-1])}
        and o.status = 'closed' and not oi.is_comp
        and o.opened_at >= ${period.start}::date and o.opened_at < ${period.end}::date
      group by 1)
    select m.*, coalesce(p.cost, 0) as plate_cost, coalesce(s.units, 0) as units, coalesce(s.revenue, 0) as revenue
    from menu_items m left join plate p on p.menu_item_id = m.id left join sold s on s.menu_item_id = m.id
    where m.tenant_id = ${ctx.tenantId} and m.is_active
    order by min(m.id) over (partition by m.category), m.price_cents desc`;

  const totalUnits = rows.reduce((s, r) => s + r.units, 0) || 1;
  const items = rows.map((r) => {
    const margin = r.price_cents - r.plate_cost;
    return {
      id: r.id, name: r.name, category: r.category, description: r.description, priceCents: r.price_cents,
      plateCostCents: r.plate_cost, foodCostPct: (100 * r.plate_cost) / r.price_cents,
      unitsSold: r.units, revenueCents: r.revenue, marginCents: margin, mixPct: (100 * r.units) / totalUnits,
    };
  });
  // Classic menu-engineering matrix: popularity vs. avg contribution margin
  const avgMargin = items.reduce((s, i) => s + i.marginCents * i.unitsSold, 0) / totalUnits;
  const popThreshold = (100 / Math.max(items.length, 1)) * 0.7;
  return items.map((i) => {
    const popular = i.mixPct >= popThreshold, profitable = i.marginCents >= avgMargin;
    return { ...i, quadrant: popular && profitable ? "Star" : popular ? "Plowhorse" : profitable ? "Puzzle" : "Dog" } as MenuRow;
  });
}

export async function getMenuItem(ctx: Ctx, id: number) {
  const [item] = await sql`select * from menu_items where id = ${id} and tenant_id = ${ctx.tenantId}`;
  if (!item) return null;
  const [recipe] = await sql`select * from recipes where menu_item_id = ${id} and tenant_id = ${ctx.tenantId}`;
  const ingredients = recipe
    ? await sql`
        select i.name, i.unit, i.supplier_category, ri.quantity, i.cost_per_unit_cents::float8 as unit_cost,
               (ri.quantity * i.cost_per_unit_cents)::float8 as line_cost
        from recipe_ingredients ri join ingredients i on i.id = ri.ingredient_id
        where ri.recipe_id = ${recipe.id} and ri.tenant_id = ${ctx.tenantId} order by line_cost desc`
    : [];
  const plateCost = ingredients.reduce((s, r) => s + r.line_cost, 0);
  return { item, recipe, ingredients, plateCost };
}
