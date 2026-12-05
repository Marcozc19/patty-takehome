import { platform, useCollection, useData } from "@platform/sdk";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { calculateBonus, rulesFrom, usd } from "../lib/bonus";

type Month = { value: string; label: string; from: string; to: string; partial: boolean };
type Payout = { month: string; amount: number; fiveStarCount: number; status: "pending" | "approved"; approvedBy?: string };

export function CorporateView({ month }: { month: Month }) {
  const { locations, user } = platform.context;
  const reviews = useData("reviews", { from: month.from, to: month.to, limit: 1000 });
  const payouts = useCollection<Payout>("payouts", { where: { month: month.value } });

  if (reviews.loading) return <Skeleton className="h-64 w-full" />;
  if (reviews.error) return <p className="text-sm text-destructive">Couldn&apos;t load reviews: {reviews.error}</p>;

  const rows = locations.map((loc) => {
    const rules = rulesFrom(platform.settingsFor(loc.id));
    const result = calculateBonus((reviews.data ?? []).filter((r) => r.locationId === loc.id), rules);
    const payout = payouts.records.find((p) => p.locationId === loc.id);
    return { loc, rules, result, payout };
  });
  const total = rows.reduce((s, r) => s + r.result.amount, 0);
  const pending = rows.filter((r) => r.payout?.status === "pending").length;

  async function approve(id: number) {
    await payouts.collection.update(id, { status: "approved", approvedBy: user.name });
    payouts.reload();
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardDescription>All {locations.length} locations, {month.label}</CardDescription>
          <CardTitle className="text-4xl font-semibold tracking-tight">{usd(total)}</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Total bonus across locations. {pending ? `${pending} payout${pending === 1 ? "" : "s"} waiting for your approval.` : "No payouts waiting for approval."}
        </CardContent>
      </Card>
      <Card className="py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-6">Location</TableHead>
              <TableHead className="text-right">Reviews</TableHead>
              <TableHead className="text-right">Avg rating</TableHead>
              <TableHead className="text-right">Five-star</TableHead>
              <TableHead className="text-right">Rate</TableHead>
              <TableHead className="text-right">Bonus</TableHead>
              <TableHead className="pr-6">Payout</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ loc, rules, result, payout }) => (
              <TableRow key={loc.id}>
                <TableCell className="pl-6 font-medium">{loc.name}</TableCell>
                <TableCell className="text-right">{result.totalReviews}</TableCell>
                <TableCell className="text-right">{result.avgRating ? result.avgRating.toFixed(2) : "–"}</TableCell>
                <TableCell className="text-right">{result.fiveStarCount}</TableCell>
                <TableCell className="text-right text-muted-foreground">{usd(rules.perFiveStar)}</TableCell>
                <TableCell className="text-right font-medium">{usd(result.amount)}{result.capped && <span className="ml-1 text-xs text-muted-foreground">(cap)</span>}</TableCell>
                <TableCell className="pr-6">
                  {!payout ? <span className="text-sm text-muted-foreground">Not submitted</span>
                    : payout.status === "approved" ? <Badge>Approved</Badge>
                    : <Button size="sm" onClick={() => approve(payout.id)}>Approve {usd(payout.amount)}</Button>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </>
  );
}
