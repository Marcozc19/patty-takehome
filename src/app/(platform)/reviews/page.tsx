import Link from "next/link";
import { SubmitButton } from "@/components/pending";
import { notFound } from "next/navigation";
import clsx from "clsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getCtx, scopeLocations } from "@/server/context";
import { getPeriod } from "@/server/period";
import { getReviewSummaries, getWeeklyRatings, listReviews, type ReviewSummary } from "@/server/data/reviews";
import { getPnl } from "@/server/data/pnl";
import { replyAction } from "@/server/actions";
import {PageHeader, Section, Delta, Stars, Flag, FilterLink, th, td } from "@/components/platform";
import { Textarea } from "@/components/ui/textarea";
import { MultiLineChart } from "@/components/charts";
import { money, pct, delta, relDays, TARGETS } from "@/lib/format";

type SP = Promise<{ location?: string; rating?: string; status?: string; more?: string }>;

export default async function ReviewsPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const ctx = await getCtx();
  const period = await getPeriod();
  const corp = ctx.role === "corporate";
  const feedLocs = scopeLocations(ctx, sp.location);
  if (feedLocs.length === 0) notFound();

  const [summaries, trend, feed, pnl] = await Promise.all([
    getReviewSummaries(ctx, period),
    getWeeklyRatings(ctx, period),
    listReviews(ctx, feedLocs, { rating: sp.rating, status: sp.status, limit: sp.more ? 100 : 20 }),
    getPnl(ctx, period),
  ]);
  const total = aggregate(summaries);
  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams(Object.entries({ ...sp, ...patch }).filter(([, v]) => v) as [string, string][]);
    return `/reviews${p.toString() ? `?${p}` : ""}#feed`;
  };
  const selected = sp.location ? ctx.locations.find((l) => l.id === feedLocs[0]) : undefined;

  return (
    <>
      <PageHeader title={corp ? "Locations, reviews & ratings" : "Reviews & ratings"}
        scope={corp ? `All ${ctx.locations.length} ${ctx.tenant.name} locations` : `${ctx.locations[0].name}, ${ctx.locations[0].address}`}
        period={period.label} />

      {/* aggregate strip */}
      <div className="mb-6 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-4">
        <Big label={corp ? "Average rating, all locations" : "Average rating"} value={total.avgRating.toFixed(2)}
          extra={<><Stars value={total.avgRating} /> <Delta value={total.avgRating - total.prevAvgRating} suffix="" digits={2} className="text-xs" /></>} />
        <Big label="New reviews" value={String(total.count)} extra={<Distribution dist={total.distribution} />} />
        <Big label="Replied to" value={pct(total.replyRate, 0)} extra={<span className="text-xs text-ink-3">Target {TARGETS.replyRate}% or more</span>} />
        <Big label="Still waiting for a reply" value={String(total.unreplied)} extra={<span className="text-xs text-ink-3">{total.lowUnreplied} of them at 3 stars or below</span>} />
      </div>

      {corp && (
        <Section title="Locations" description="Ratings next to each store's numbers for the same 4 weeks. Select a location to filter the reviews below.">
          <div className="overflow-x-auto">
            <Table className="w-full">
              <TableHeader>
                <TableRow>
                  <TableHead className={th}>Location</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Rating</TableHead>
                  <TableHead className={th}>Breakdown</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Reviews</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Replied</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Waiting</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Revenue</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Net margin</TableHead>
                  <TableHead className={clsx(th, "text-right")}>Labor</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {summaries.map((s) => {
                  const p = pnl.byLocation.find((x) => x.locationId === s.locationId)!;
                  const active = sp.location === String(s.locationId);
                  return (
                    <TableRow key={s.locationId} className={clsx("border-b border-rule-soft last:border-0", active ? "bg-accent" : "hover:bg-accent/60")}>
                      <TableCell className={td}>
                        <Link href={qs({ location: active ? undefined : String(s.locationId) })} className="font-medium hover:underline">{s.name}</Link>
                        <div className="text-xs text-ink-3">{s.address.replace(/, CA \d+$/, "")}</div>
                      </TableCell>
                      <TableCell className={clsx(td, "num text-right", s.avgRating < TARGETS.rating && "text-destructive font-medium")}>
                        {s.avgRating.toFixed(2)}
                        <div><Delta value={s.avgRating - s.prevAvgRating} suffix="" digits={2} className="text-xs" /></div>
                      </TableCell>
                      <TableCell className={td}><Distribution dist={s.distribution} /></TableCell>
                      <TableCell className={clsx(td, "num text-right")}>{s.count}</TableCell>
                      <TableCell className={clsx(td, "num text-right", s.replyRate < TARGETS.replyRate && "text-destructive")}>{pct(s.replyRate, 0)}</TableCell>
                      <TableCell className={clsx(td, "num text-right")}>{s.unreplied}</TableCell>
                      <TableCell className={clsx(td, "num text-right")}>
                        {money(p.current.revenue, { compact: true })}
                        <div><Delta value={delta(p.current.revenue, p.previous.revenue)} className="text-xs" /></div>
                      </TableCell>
                      <TableCell className={clsx(td, "num text-right")}>{pct(p.current.netMargin)}</TableCell>
                      <TableCell className={clsx(td, "num text-right", p.current.laborPct > TARGETS.laborPct && "text-destructive")}>{pct(p.current.laborPct)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </Section>
      )}

      <Section className={corp ? "mt-6" : ""} title="Rating trend" description="3-week rolling average">
        <MultiLineChart data={trend} series={ctx.locations.map((l) => l.name)} unit="★" domain={[2.5, 5]} target={TARGETS.rating} />
      </Section>

      <div id="feed" className="scroll-mt-6">
        <Section className="mt-6" title={selected && corp ? `Reviews at ${selected.name}` : "Reviews"}
          description={`Showing the latest ${feed.length}`}
          aside={
            <div className="flex flex-wrap items-center gap-1">
              {[[undefined, "All ratings"], ["low", "3★ and below"], ["high", "4★ and up"]].map(([v, l]) => (
                <FilterLink key={l} href={qs({ rating: v })} active={sp.rating === v}>{l}</FilterLink>
              ))}
              <span className="mx-1 h-4 w-px bg-border" />
              {[[undefined, "Any"], ["unreplied", "Waiting"], ["replied", "Replied"]].map(([v, l]) => (
                <FilterLink key={l} href={qs({ status: v })} active={sp.status === v}>{l}</FilterLink>
              ))}
            </div>
          }>
          <ul className="divide-y divide-rule-soft">
            {feed.map((r) => (
              <li key={r.id} className="px-5 py-4">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Stars value={r.rating} />
                  <span className="text-[13.5px] font-medium">{r.author}</span>
                  <span className="text-xs text-ink-3">{sourceLabel(r.source)}, {relDays(r.createdAt, period.asOf)}</span>
                  {corp && <Flag tone="muted">{r.locationName}</Flag>}
                </div>
                <p className="mt-1.5 max-w-[72ch] text-[14px] leading-relaxed">{r.body}</p>
                {r.reply ? (
                  <div className="mt-2.5 max-w-[72ch] border-l-2 border-brand pl-3 text-[13px] text-ink-2">
                    <span className="font-medium text-foreground">Reply from {r.repliedByName ?? "the team"}</span> {r.reply}
                  </div>
                ) : !corp ? (
                  <details className="group mt-2.5 max-w-[72ch]">
                    <summary className="inline-flex cursor-pointer list-none rounded-md border border-border px-2.5 py-1 text-[12.5px] font-medium transition-all select-none hover:bg-accent active:scale-[0.97] active:brightness-90">Reply</summary>
                    <form action={replyAction} className="mt-2 space-y-2">
                      <input type="hidden" name="reviewId" value={r.id} />
                      <label htmlFor={`reply-${r.id}`} className="sr-only">Reply to {r.author}</label>
                      <Textarea id={`reply-${r.id}`} name="reply" required rows={3} maxLength={1000}
                        placeholder={`Hi ${r.author.split(" ")[0]}, thanks for…`}
                        className="bg-card text-[13.5px]" />
                      <SubmitButton size="sm" pendingLabel="Posting…">Post reply</SubmitButton>
                    </form>
                  </details>
                ) : (
                  <p className="mt-2 text-xs text-ink-3">No reply yet</p>
                )}
              </li>
            ))}
            {feed.length === 0 && <li className="px-5 py-6 text-sm text-ink-3">No reviews match these filters.</li>}
          </ul>
          {!sp.more && feed.length === 20 && (
            <div className="border-t border-rule-soft px-5 py-3"><Link href={qs({ more: "1" })} className="text-[13px] font-medium hover:underline">Show more reviews</Link></div>
          )}
        </Section>
      </div>
    </>
  );
}

const sourceLabel = (s: string) => ({ google: "Google", yelp: "Yelp", internal: "In-store survey" }[s] ?? s);

function aggregate(rows: ReviewSummary[]) {
  const count = rows.reduce((s, r) => s + r.count, 0) || 1;
  const w = (k: "avgRating" | "replyRate") => rows.reduce((s, r) => s + r[k] * r.count, 0) / count;
  const prevN = rows.length || 1;
  return {
    avgRating: w("avgRating"), prevAvgRating: rows.reduce((s, r) => s + r.prevAvgRating, 0) / prevN,
    count: rows.reduce((s, r) => s + r.count, 0), replyRate: w("replyRate"),
    unreplied: rows.reduce((s, r) => s + r.unreplied, 0), lowUnreplied: rows.reduce((s, r) => s + r.lowUnreplied, 0),
    distribution: [0, 1, 2, 3, 4].map((i) => rows.reduce((s, r) => s + (r.distribution[i] ?? 0), 0)),
  };
}

function Big({ label, value, extra }: { label: string; value: string; extra?: React.ReactNode }) {
  return (
    <div className="bg-card px-5 py-4">
      <div className="text-xs text-ink-3">{label}</div>
      <div className="num mt-1 text-[26px] font-semibold tracking-[-0.01em]">{value}</div>
      <div className="mt-1 flex items-center gap-2">{extra}</div>
    </div>
  );
}

function Distribution({ dist }: { dist: number[] }) {
  const max = Math.max(...dist, 1);
  return (
    <div className="flex h-6 items-end gap-[3px]" role="img" aria-label={dist.map((n, i) => `${i + 1} star: ${n}`).join(", ")}>
      {dist.map((n, i) => (
        <div key={i} className="w-2.5 rounded-t-[2px]" title={`${i + 1}★: ${n}`}
          style={{ height: `${Math.max(8, (100 * n) / max)}%`, background: i >= 3 ? "var(--brand)" : i === 2 ? "#a3b3ac" : "#b42318", opacity: n ? 1 : 0.2 }} />
      ))}
    </div>
  );
}
