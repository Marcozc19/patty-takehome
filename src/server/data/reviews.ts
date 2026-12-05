import "server-only";
import { client as sql } from "@/db";
import type { Ctx } from "../context";
import { addDays, type Period } from "../period";

export type ReviewSummary = {
  locationId: number; name: string; city: string; address: string;
  avgRating: number; prevAvgRating: number; count: number; replyRate: number; unreplied: number; lowUnreplied: number;
  distribution: number[]; // index 0 → 1★ … 4 → 5★
};

export async function getReviewSummaries(ctx: Ctx, period: Period, locIds = ctx.locationIds): Promise<ReviewSummary[]> {
  if (!locIds.length) return [];
  const rows = await sql`
    select location_id,
      avg(rating) filter (where created_at >= ${period.start}::date and created_at < ${period.end}::date)::float8 as avg_cur,
      avg(rating) filter (where created_at >= ${period.prevStart}::date and created_at < ${period.prevEnd}::date)::float8 as avg_prev,
      count(*) filter (where created_at >= ${period.start}::date and created_at < ${period.end}::date)::int as n,
      (count(*) filter (where reply is not null and created_at >= ${period.start}::date and created_at < ${period.end}::date))::int as replied,
      count(*) filter (where reply is null and created_at >= ${period.start}::date and created_at < ${period.end}::date)::int as unreplied_all,
      count(*) filter (where reply is null and rating <= 3 and created_at >= ${period.start}::date and created_at < ${period.end}::date)::int as low_unreplied,
      array[1,2,3,4,5]::int[] as stars,
      array(select count(r2.id)::int from generate_series(1,5) s left join reviews r2 on r2.rating = s
             and r2.tenant_id = r.tenant_id and r2.location_id = r.location_id
             and r2.created_at >= ${period.start}::date and r2.created_at < ${period.end}::date group by s order by s) as dist
    from reviews r
    where tenant_id = ${ctx.tenantId} and location_id in ${sql(locIds)}
      and created_at >= ${addDays(period.end, -180)}::date
    group by location_id, tenant_id`;
  return locIds.map((id) => {
    const r = rows.find((x) => x.location_id === id);
    const loc = ctx.locations.find((l) => l.id === id)!;
    return {
      locationId: id, name: loc.name, city: loc.city, address: loc.address,
      avgRating: r?.avg_cur ?? 0, prevAvgRating: r?.avg_prev ?? 0, count: r?.n ?? 0,
      replyRate: r?.n ? (100 * r.replied) / r.n : 0, unreplied: r?.unreplied_all ?? 0, lowUnreplied: r?.low_unreplied ?? 0,
      distribution: (r?.dist as number[]) ?? [0, 0, 0, 0, 0],
    };
  });
}

/** Weekly avg rating per location (for trend charts). */
export async function getWeeklyRatings(ctx: Ctx, period: Period, weeks = 12, locIds = ctx.locationIds) {
  if (!locIds.length) return [];
  const start = addDays(period.end, -(weeks + 2) * 7); // +2 weeks warm-up for the rolling window
  const rows = await sql`
    select date_trunc('week', created_at at time zone 'America/Los_Angeles')::date::text as wk, location_id,
           avg(rating)::float8 as avg, count(*)::int as n
    from reviews where tenant_id = ${ctx.tenantId} and location_id in ${sql(locIds)}
      and created_at >= ${start}::date and created_at < ${period.end}::date
    group by 1, 2 order by 1`;
  const wks = [...new Set(rows.map((r) => r.wk as string))].sort();
  // 3-week rolling average smooths the low weekly review counts
  return wks.map((wk, i) => ({ wk, i })).filter(({ i }) => i >= 2).map(({ wk, i }) => {
    const point: Record<string, string | number | null> = {
      label: new Date(wk + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
    };
    for (const id of locIds) {
      const win = rows.filter((r) => r.location_id === id && wks.indexOf(r.wk) <= i && wks.indexOf(r.wk) > i - 3);
      const n = win.reduce((s, r) => s + r.n, 0);
      const name = ctx.locations.find((l) => l.id === id)!.name;
      point[name] = n ? Math.round((win.reduce((s, r) => s + r.avg * r.n, 0) / n) * 100) / 100 : null;
    }
    return point;
  });
}

export type ReviewRow = {
  id: number; locationId: number; locationName: string; source: string; rating: number; author: string; body: string;
  createdAt: Date; reply: string | null; repliedAt: Date | null; repliedByName: string | null;
};

export async function listReviews(
  ctx: Ctx, locIds: number[], filters: { rating?: string; status?: string; limit?: number } = {},
): Promise<ReviewRow[]> {
  if (!locIds.length) return [];
  const rating = filters.rating === "low" ? sql`and r.rating <= 3` : filters.rating === "high" ? sql`and r.rating >= 4` : sql``;
  const status = filters.status === "unreplied" ? sql`and r.reply is null` : filters.status === "replied" ? sql`and r.reply is not null` : sql``;
  const rows = await sql`
    select r.*, l.name as location_name, u.name as replied_by_name
    from reviews r join locations l on l.id = r.location_id left join users u on u.id = r.replied_by
    where r.tenant_id = ${ctx.tenantId} and r.location_id in ${sql(locIds)} ${rating} ${status}
    order by r.created_at desc limit ${filters.limit ?? 50}`;
  return rows.map((r) => ({
    id: r.id, locationId: r.location_id, locationName: r.location_name, source: r.source, rating: r.rating, author: r.author,
    body: r.body, createdAt: r.created_at, reply: r.reply, repliedAt: r.replied_at, repliedByName: r.replied_by_name,
  }));
}

/** Scoped write: only succeeds if the review is inside the caller's tenant + locations. */
export async function replyToReview(ctx: Ctx, reviewId: number, reply: string) {
  const text = reply.trim().slice(0, 1000);
  if (!text) throw new Error("Reply cannot be empty");
  const res = await sql`
    update reviews set reply = ${text}, replied_at = now(), replied_by = ${ctx.user.id}
    where id = ${reviewId} and tenant_id = ${ctx.tenantId} and location_id in ${sql(ctx.locationIds)}
    returning id`;
  if (res.length === 0) throw new Error("Review not found");
}
