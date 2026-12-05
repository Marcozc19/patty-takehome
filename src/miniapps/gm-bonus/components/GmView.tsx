import { platform, useCollection, useData } from "@platform/sdk";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Star } from "lucide-react";
import { useState } from "react";
import { calculateBonus, rulesFrom, usd } from "../lib/bonus";

type Month = { value: string; label: string; from: string; to: string; partial: boolean };
type Payout = { month: string; amount: number; fiveStarCount: number; status: "pending" | "approved"; approvedBy?: string };

export function GmView({ month }: { month: Month }) {
  const location = platform.context.locations[0];
  const rules = rulesFrom(platform.settings);
  const reviews = useData("reviews", { from: month.from, to: month.to, limit: 1000 });
  const payouts = useCollection<Payout>("payouts", { where: { month: month.value } });
  const [saving, setSaving] = useState(false);

  if (reviews.loading) return <Skeleton className="h-64 w-full" />;
  if (reviews.error) return <p className="text-sm text-destructive">Couldn&apos;t load reviews: {reviews.error}</p>;

  const r = calculateBonus(reviews.data ?? [], rules);
  const existing = payouts.records[0];

  async function submit() {
    setSaving(true);
    await payouts.collection.insert({ month: month.value, amount: r.amount, fiveStarCount: r.fiveStarCount, status: "pending" });
    payouts.reload();
    setSaving(false);
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardDescription>{location.name}, {month.label}</CardDescription>
          <CardTitle className="text-4xl font-semibold tracking-tight">{usd(r.amount)}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm">
            <span className="font-medium">{r.fiveStarCount} five-star reviews</span> × {usd(rules.perFiveStar)} = {usd(r.uncapped)}
            {r.capped && <span className="text-muted-foreground">, capped at {usd(rules.monthlyCap)}</span>}
          </p>
          <div className="flex flex-col gap-1.5">
            <Progress value={Math.min(100, (100 * r.uncapped) / rules.monthlyCap)} />
            <p className="text-xs text-muted-foreground">{usd(r.amount)} of the {usd(rules.monthlyCap)} monthly cap</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {existing ? (
              <Badge variant={existing.status === "approved" ? "default" : "secondary"}>
                {existing.status === "approved" ? `Approved by ${existing.approvedBy ?? "corporate"}` : `Submitted, waiting for approval (${usd(existing.amount)})`}
              </Badge>
            ) : month.partial ? (
              <p className="text-sm text-muted-foreground">You can submit once the month is over.</p>
            ) : (
              <Button onClick={submit} disabled={saving || r.amount === 0}>{saving ? "Submitting…" : "Submit for approval"}</Button>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-5 md:grid-cols-[1fr_2fr]">
        <Card>
          <CardHeader><CardTitle className="text-base">How this was calculated</CardTitle></CardHeader>
          <CardContent>
            <dl className="flex flex-col gap-2 text-sm">
              <Row k="Reviews this month" v={String(r.totalReviews)} />
              <Row k="Average rating" v={r.avgRating ? r.avgRating.toFixed(2) : "–"} />
              <Row k="Five-star reviews" v={String(r.fiveStarCount)} />
              <Row k="Bonus per five-star" v={usd(rules.perFiveStar)} />
              <Row k="Monthly cap" v={usd(rules.monthlyCap)} />
              <Row k="Survey reviews" v={rules.countSurveys ? "Counted" : "Not counted"} />
            </dl>
            <p className="mt-3 text-xs text-muted-foreground">Rules are set by corporate.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Five-star reviews that counted</CardTitle>
            <CardDescription>{r.fiveStarCount === 0 ? "None yet this month." : `${r.fiveStarCount} reviews`}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col divide-y">
              {r.qualifying.slice(0, 8).map((rv) => (
                <li key={rv.id} className="py-2.5 first:pt-0">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="flex text-brand">{[0, 1, 2, 3, 4].map((i) => <Star key={i} className="size-3 fill-current" />)}</span>
                    {rv.author}, {rv.source === "internal" ? "survey" : rv.source}, {rv.date}
                  </div>
                  <p className="mt-1 text-sm">{rv.body}</p>
                </li>
              ))}
            </ul>
            {r.fiveStarCount > 8 && <p className="pt-2 text-xs text-muted-foreground">And {r.fiveStarCount - 8} more.</p>}
          </CardContent>
        </Card>
      </div>
    </>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-4"><dt className="text-muted-foreground">{k}</dt><dd className="font-medium">{v}</dd></div>;
}
