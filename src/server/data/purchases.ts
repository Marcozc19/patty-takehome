import "server-only";
import { client as sql } from "@/db";
import type { Ctx } from "../context";
import type { Period } from "../period";

export type PurchaseOrderRow = {
  id: number; locationId: number; locationName: string; supplier: string; category: string;
  orderedAt: Date; expectedAt: Date; receivedAt: Date | null; status: "draft" | "ordered" | "received"; totalCents: number; lineCount: number;
};

export async function listPurchaseOrders(
  ctx: Ctx, locIds: number[], filters: { status?: string; supplier?: string; limit?: number } = {},
): Promise<PurchaseOrderRow[]> {
  if (!locIds.length) return [];
  const status = filters.status && ["draft", "ordered", "received"].includes(filters.status) ? sql`and po.status = ${filters.status}` : sql``;
  const supplier = filters.supplier ? sql`and po.supplier_id = ${Number(filters.supplier)}` : sql``;
  const rows = await sql`
    select po.*, l.name as location_name, s.name as supplier, s.category,
      (select count(*)::int from purchase_order_lines pol where pol.purchase_order_id = po.id) as line_count
    from purchase_orders po join locations l on l.id = po.location_id join suppliers s on s.id = po.supplier_id
    where po.tenant_id = ${ctx.tenantId} and po.location_id in ${sql(locIds)} ${status} ${supplier}
    order by case po.status when 'ordered' then 0 when 'draft' then 1 else 2 end, po.expected_at desc
    limit ${filters.limit ?? 60}`;
  return rows.map((r) => ({
    id: r.id, locationId: r.location_id, locationName: r.location_name, supplier: r.supplier, category: r.category,
    orderedAt: r.ordered_at, expectedAt: r.expected_at, receivedAt: r.received_at, status: r.status, totalCents: r.total_cents, lineCount: r.line_count,
  }));
}

export async function getPurchaseOrder(ctx: Ctx, id: number) {
  const [po] = await sql`
    select po.*, l.name as location_name, s.name as supplier, s.category
    from purchase_orders po join locations l on l.id = po.location_id join suppliers s on s.id = po.supplier_id
    where po.id = ${id} and po.tenant_id = ${ctx.tenantId} and po.location_id in ${sql(ctx.locationIds)}`;
  if (!po) return null;
  const lines = await sql`
    select pol.*, i.name, i.unit from purchase_order_lines pol join ingredients i on i.id = pol.ingredient_id
    where pol.purchase_order_id = ${id} and pol.tenant_id = ${ctx.tenantId} order by pol.quantity * pol.unit_cost_cents desc`;
  return { po, lines };
}

export async function getSpendBreakdown(ctx: Ctx, period: Period, locIds: number[]) {
  if (!locIds.length) return { bySupplier: [], byLocation: [] };
  const supplierRows = await sql`
    select s.id, s.name, s.category, sum(po.total_cents)::float8 as total
    from purchase_orders po join suppliers s on s.id = po.supplier_id
    where po.tenant_id = ${ctx.tenantId} and po.location_id in ${sql(locIds)} and po.status <> 'draft'
      and (po.expected_at at time zone 'America/Los_Angeles')::date >= ${period.start}::date
      and (po.expected_at at time zone 'America/Los_Angeles')::date < ${period.end}::date
    group by 1, 2, 3 order by 4 desc`;
  const locationRows = await sql`
    select po.location_id, sum(po.total_cents)::float8 as total
    from purchase_orders po
    where po.tenant_id = ${ctx.tenantId} and po.location_id in ${sql(locIds)} and po.status <> 'draft'
      and (po.expected_at at time zone 'America/Los_Angeles')::date >= ${period.start}::date
      and (po.expected_at at time zone 'America/Los_Angeles')::date < ${period.end}::date
    group by 1`;
  return {
    bySupplier: supplierRows.map((r) => ({ id: r.id as number, name: r.name as string, category: r.category as string, total: r.total as number })),
    byLocation: locationRows.map((r) => ({ locationId: r.location_id as number, total: r.total as number })),
  };
}

export async function listSuppliers(ctx: Ctx) {
  return (await sql`select id, name, category from suppliers where tenant_id = ${ctx.tenantId} order by name`).map((r) => ({
    id: r.id as number, name: r.name as string, category: r.category as string,
  }));
}

/** Scoped write: GM (or corporate) marks an open PO as received. */
export async function markReceived(ctx: Ctx, poId: number) {
  const res = await sql`
    update purchase_orders set status = 'received', received_at = now()
    where id = ${poId} and tenant_id = ${ctx.tenantId} and location_id in ${sql(ctx.locationIds)} and status = 'ordered'
    returning id`;
  if (res.length === 0) throw new Error("Purchase order not found or not open");
}
