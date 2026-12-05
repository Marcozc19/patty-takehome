import Link from "next/link";
import { getCtx } from "@/server/context";
import { getPeriod } from "@/server/period";
import { getPnl, getWeeklyPnl, getSalesMix, type LocationPnl } from "@/server/data/pnl";
import { getReviewSummaries, listReviews, type ReviewSummary } from "@/server/data/reviews";
import { listPurchaseOrders } from "@/server/data/purchases";
import { getNewAppNotices } from "@/server/data/apps";
import { AppIcon } from "@/components/app-icon";
import { PnlTicket } from "@/components/pnl-ticket";
import { WeeklyPnlChart, MultiLineChart } from "@/components/charts";
import { MixBars } from "@/components/mix-bars";
import { PageHeader, Section, Delta, Flag, Stars, th, td } from "@/components/platform";
import { money, pct, delta, date, relDays, TARGETS, CHANNEL_LABEL, DAYPART_LABEL } from "@/lib/format";
import clsx from "clsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export default async function DashboardPage() {
  const ctx = await getCtx();
  const period = await getPeriod();
  const [pnl, weekly, reviews] = await Promise.all([getPnl(ctx, period), getWeeklyPnl(ctx, period), getReviewSummaries(ctx, period)]);
  return ctx.role === "corporate"
    ? <CorporateDashboard {...{ ctx, period, pnl, weekly, reviews }} />
    : <GmDashboard {...{ ctx, period, pnl, weekly, reviews }} />;
}

type Props = {
  ctx: Awaited<ReturnType<typeof getCtx>>;
  period: Awaited<ReturnType<typeof getPeriod>>;
  pnl: Awaited<ReturnType<typeof getPnl>>;
  weekly: Awaited<ReturnType<typeof getWeeklyPnl>>;
  reviews: ReviewSummary[];
};

// ─────────────────────────────────────────────────────────────────────────────
async function CorporateDashboard({ ctx, period, pnl, weekly, reviews }: Props) {
  const alerts = buildAlerts(pnl.byLocation, reviews);
  const marginSeries = weekly.map((w) => ({ label: w.label, ...w.perLocation }));
  return (
    <>
      <PageHeader title={`Good morning, ${ctx.user.name.split(" ")[0]}`} scope={`All ${ctx.locations.length} ${ctx.tenant.name} locations`} period={period.label} />

      <PnlTicket current={pnl.total.current} previous={pnl.total.previous} title="Brand P&L" />

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[1fr_340px]">
        <Section title="Locations" description="Same 4 weeks. Cells outside target are highlighted.">
          <div className="overflow-x-auto">
            <Table className="w-full">
              <TableHeader>
                <TableRow>
                  <TableHead className={th}>Location</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Revenue</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Net margin</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Food</TableHead>
                  <TableHead className={clsx(th, "text-right")} title="Actual food cost minus recipe-based theoretical cost">Waste gap</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Labor</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Prime</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Rating</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pnl.byLocation.map((l) => {
                  const r = reviews.find((x) => x.locationId === l.locationId)!;
                  const c = l.current;
                  return (
                    <TableRow key={l.locationId} className="border-b border-rule-soft last:border-0 hover:bg-accent/60">
                      <TableCell className={td}>
                        <Link href={`/reviews?location=${l.locationId}`} className="font-medium hover:underline">{l.name}</Link>
                      </TableCell>
                      <TableCell className={clsx(td, "num text-right")}>
                        {money(c.revenue, { compact: true })} <Delta value={delta(c.revenue, l.previous.revenue)} className="ml-1 text-xs" />
                      </TableCell>
                      <TableCell className={clsx(td, "num text-right font-medium")}>{pct(c.netMargin)}</TableCell>
                      <TableCell className={clsx(td, "num text-right")}>{pct(c.foodPct)}</TableCell>
                      <TableCell className={clsx(td, "num text-right", c.variancePct > TARGETS.variancePts && "bg-[#fde8e6] text-destructive")}>+{c.variancePct.toFixed(1)} pts</TableCell>
                      <TableCell className={clsx(td, "num text-right", c.laborPct > TARGETS.laborPct && "bg-[#fde8e6] text-destructive")}>{pct(c.laborPct)}</TableCell>
                      <TableCell className={clsx(td, "num text-right", c.primePct > TARGETS.primePct && "bg-[#fde8e6] text-destructive")}>{pct(c.primePct)}</TableCell>
                      <TableCell className={clsx(td, "num text-right", r.avgRating < TARGETS.rating && "bg-[#fde8e6] text-destructive")}>
                        {r.avgRating.toFixed(2)} <Delta value={r.avgRating - r.prevAvgRating} suffix="" digits={2} className="ml-1 text-xs" />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <p className="border-t border-rule-soft px-4 py-2.5 text-xs text-ink-3">
            Targets: labor ≤ {TARGETS.laborPct}%, prime cost ≤ {TARGETS.primePct}%, waste gap ≤ {TARGETS.variancePts} pts, rating ≥ {TARGETS.rating}.
          </p>
        </Section>

        <Section title="Needs attention" description={`${alerts.length} item${alerts.length === 1 ? "" : "s"} across your locations`}>
          {alerts.length === 0 ? (
            <p className="px-5 py-6 text-sm text-ink-3">Every location is on target.</p>
          ) : (
            <ul className="divide-y divide-rule-soft">
              {alerts.map((a, i) => (
                <li key={i} className="px-5 py-3">
                  <div className="flex items-center gap-2">
                    <Flag tone={a.tone}>{a.location}</Flag>
                  </div>
                  <p className="mt-1 text-[13.5px] leading-snug">{a.text}</p>
                  <Link href={a.href} className="mt-1 inline-block text-[12.5px] text-ink-2 underline-offset-2 hover:underline">{a.cta}</Link>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Section title="Weekly revenue and where it went" description="Last 12 weeks, all locations">
          <WeeklyPnlChart data={weekly} />
        </Section>
        <Section title="Net margin by location" description="Weekly, last 12 weeks">
          <MultiLineChart data={marginSeries} series={ctx.locations.map((l) => l.name)} unit="%" />
        </Section>
      </div>
    </>
  );
}

function buildAlerts(locs: LocationPnl[], reviews: ReviewSummary[]) {
  const out: { location: string; text: string; href: string; cta: string; tone: "neg" | "warn"; weight: number }[] = [];
  for (const l of locs) {
    const c = l.current, r = reviews.find((x) => x.locationId === l.locationId)!;
    const revChange = delta(c.revenue, l.previous.revenue);
    if (r.avgRating - r.prevAvgRating <= -0.25 || r.avgRating < TARGETS.rating)
      out.push({ location: l.name, tone: "neg", weight: 5, href: `/reviews?location=${l.locationId}&rating=low`, cta: "Read low reviews",
        text: `Rating is ${r.avgRating.toFixed(2)}, down ${(r.prevAvgRating - r.avgRating).toFixed(2)} from the previous 4 weeks.` });
    if (c.laborPct > TARGETS.laborPct + 1)
      out.push({ location: l.name, tone: "neg", weight: 4, href: `/reviews?location=${l.locationId}`, cta: "See location",
        text: `Labor is ${pct(c.laborPct)} of sales, ${(c.laborPct - TARGETS.laborPct).toFixed(1)} pts over target.` });
    if (c.variancePct > TARGETS.variancePts)
      out.push({ location: l.name, tone: "warn", weight: 3, href: `/purchases?location=${l.locationId}`, cta: "See purchases",
        text: `Food purchases are ${c.variancePct.toFixed(1)} pts above what recipes predict. Check waste and portioning.` });
    if (revChange < -4)
      out.push({ location: l.name, tone: "warn", weight: 2, href: `/reviews?location=${l.locationId}`, cta: "See location",
        text: `Revenue is down ${Math.abs(revChange).toFixed(1)}% vs. the previous 4 weeks.` });
    if (r.lowUnreplied >= 3)
      out.push({ location: l.name, tone: "warn", weight: 1, href: `/reviews?location=${l.locationId}&status=unreplied&rating=low`, cta: "See unanswered reviews",
        text: `${r.lowUnreplied} reviews at 3 stars or below have no reply.` });
  }
  return out.sort((a, b) => b.weight - a.weight).slice(0, 7);
}

// ─────────────────────────────────────────────────────────────────────────────
async function GmDashboard({ ctx, period, pnl, weekly, reviews }: Props) {
  const loc = ctx.locations[0];
  const r = reviews[0];
  const c = pnl.total.current;
  const [openPOs, waiting, mix, notices] = await Promise.all([
    listPurchaseOrders(ctx, ctx.locationIds, { status: "ordered", limit: 10 }),
    listReviews(ctx, ctx.locationIds, { status: "unreplied", limit: 4 }),
    getSalesMix(ctx, period),
    getNewAppNotices(ctx),
  ]);
  const checks = [
    { label: "Labor", value: c.laborPct, target: TARGETS.laborPct, fmt: pct(c.laborPct), goal: `≤ ${TARGETS.laborPct}%`, ok: c.laborPct <= TARGETS.laborPct },
    { label: "Prime cost", value: c.primePct, target: TARGETS.primePct, fmt: pct(c.primePct), goal: `≤ ${TARGETS.primePct}%`, ok: c.primePct <= TARGETS.primePct },
    { label: "Waste gap", value: c.variancePct, target: TARGETS.variancePts, fmt: `+${c.variancePct.toFixed(1)} pts`, goal: `≤ ${TARGETS.variancePts} pts`, ok: c.variancePct <= TARGETS.variancePts },
    { label: "Rating", value: r.avgRating, target: TARGETS.rating, fmt: r.avgRating.toFixed(2), goal: `≥ ${TARGETS.rating}`, ok: r.avgRating >= TARGETS.rating },
    { label: "Review replies", value: r.replyRate, target: TARGETS.replyRate, fmt: pct(r.replyRate, 0), goal: `≥ ${TARGETS.replyRate}%`, ok: r.replyRate >= TARGETS.replyRate },
  ];
  return (
    <>
      <PageHeader title={`Good morning, ${ctx.user.name.split(" ")[0]}`} scope={`${loc.name}, ${loc.address}`} period={period.label} />

      {notices.map((n) => (
        <Link key={n.id} href={`/apps/${n.app_id}`}
          className="mb-5 flex items-center gap-3.5 rounded-lg border border-brand/40 bg-card px-5 py-3.5 transition-colors hover:border-brand">
          <span className="grid size-9 place-items-center rounded-lg bg-brand/12 text-brand"><AppIcon name={n.icon} size={18} /></span>
          <span className="flex-1">
            <span className="block text-[14px] font-medium">New: {n.name}, from {n.builder_name}</span>
            <span className="block text-[13px] text-ink-2">{n.body}</span>
          </span>
          <span className="text-[13px] font-medium text-brand">Open</span>
        </Link>
      ))}

      <PnlTicket current={c} previous={pnl.total.previous} title={`${loc.name} P&L`} />

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-3">
        <Section title="Deliveries to receive" description={openPOs.length ? "Open orders from suppliers" : undefined}
          aside={<Link href="/purchases?status=ordered" className="text-[12.5px] text-ink-2 hover:underline">All orders</Link>}>
          {openPOs.length === 0 ? <p className="px-5 py-6 text-sm text-ink-3">Nothing waiting. All deliveries are checked in.</p> : (
            <ul className="divide-y divide-rule-soft">
              {[...openPOs].sort((a, b) => +new Date(a.expectedAt) - +new Date(b.expectedAt)).slice(0, 5).map((po) => {
                const late = new Date(po.expectedAt) < new Date(period.asOf + "T08:00:00-08:00");
                return (
                  <li key={po.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
                    <div>
                      <Link href={`/purchases/${po.id}`} className="text-[13.5px] font-medium hover:underline">{po.supplier}</Link>
                      <div className="text-xs text-ink-3">{po.category}, expected {date(po.expectedAt, { weekday: "short", month: "short", day: "numeric" })}</div>
                    </div>
                    {late ? <Flag tone="warn">Late</Flag> : <span className="num text-[13px] text-ink-2">{money(po.totalCents)}</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section title="Reviews waiting for a reply" description={`${r.unreplied} without a reply`}
          aside={<Link href="/reviews?status=unreplied" className="text-[12.5px] text-ink-2 hover:underline">Reply</Link>}>
          {waiting.length === 0 ? <p className="px-5 py-6 text-sm text-ink-3">You&apos;re all caught up.</p> : (
            <ul className="divide-y divide-rule-soft">
              {waiting.map((w) => (
                <li key={w.id} className="px-5 py-2.5">
                  <div className="flex items-center justify-between">
                    <Stars value={w.rating} />
                    <span className="text-xs text-ink-3">{relDays(w.createdAt, period.asOf)}</span>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-[13px] text-ink-2">{w.body}</p>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Against target" description="Last 4 weeks">
          <ul className="divide-y divide-rule-soft">
            {checks.map((k) => (
              <li key={k.label} className="flex items-center justify-between px-5 py-2.5">
                <span className="text-[13.5px]">{k.label}</span>
                <span className="flex items-center gap-3">
                  <span className="text-xs text-ink-3">{k.goal}</span>
                  <Flag tone={k.ok ? "pos" : "neg"}><span className="num">{k.fmt}</span></Flag>
                </span>
              </li>
            ))}
          </ul>
        </Section>
      </div>

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[2fr_1fr]">
        <Section title="Weekly revenue and where it went" description="Last 12 weeks">
          <WeeklyPnlChart data={weekly} />
        </Section>
        <div className="grid gap-6">
          <Section title="Sales by channel"><MixBars rows={mix.channel} labels={CHANNEL_LABEL} /></Section>
          <Section title="Sales by time of day"><MixBars rows={mix.daypart} labels={DAYPART_LABEL} /></Section>
        </div>
      </div>
    </>
  );
}

